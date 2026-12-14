import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Horizon } from '@stellar/stellar-sdk';
import { securityEvent } from '../../common/security/security-log';
import { PrismaService } from '../../prisma/prisma.service';
import { SorobanReader } from './soroban-reader.service';
import { StellarService } from './stellar.service';

/** How often Horizon is asked for new operations of the platform account. */
const POLL_MS = 30_000;
/** The balance is checked every this many polls: about every ten minutes. */
const BALANCE_EVERY = 20;
/** A low balance is reported again after this long, not on every check. */
const REALERT_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Days of rent left on Trustless Work's code when the alerts start. */
const RENT_ALERT_DAYS = 30;
/** From here on the rent alert repeats every day instead of every week. */
const RENT_URGENT_DAYS = 7;
/** XLM the funding wallet spends per new account: 1 given and 1 locked as reserve. */
const XLM_PER_NEW_WALLET = 2;
/** What the network locks per entry of an account: Stellar's base reserve. */
const BASE_RESERVE_XLM = 0.5;
const PAGE = 200;

/**
 * Watches the platform account on chain. Every transaction it sends goes
 * through Pocket and is recorded in chain_operations first, so one that is not
 * there was signed somewhere else: the key leaked. That is an alert, at once.
 * It also warns before the account runs out of XLM for fees, and before the
 * rent of Trustless Work's escrow code runs out.
 */
@Injectable()
export class PlatformMonitorService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(PlatformMonitorService.name);
  protected horizon: Horizon.Server;
  private readonly minXlm: number;
  private cursor: string | null = null;
  private timer?: NodeJS.Timeout;
  private polls = 0;
  private lastLowBalanceAlert = 0;
  private lastTrustlineAlert = 0;
  private lastFundingAlert = 0;
  private lastRentCheck = 0;
  private lastRentAlert = 0;
  private readonly funding: { address: string; minXlm: number } | null;
  /** What every escrow is deployed from. Null where its rent is not watched. */
  private readonly escrowCode: { deployer: string; wasmHash: string } | null;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly stellar: StellarService,
    private readonly chain: SorobanReader,
  ) {
    this.horizon = new Horizon.Server(config.getOrThrow<string>('stellar.horizonUrl'));
    this.minXlm = config.get<number>('stellar.platformMinXlm') ?? 20;
    const fundingAddress = config.get<string>('pollar.fundingAddress');
    this.funding = fundingAddress
      ? {
          address: fundingAddress,
          minXlm: config.get<number>('pollar.fundingMinXlm') ?? 10,
        }
      : null;
    // Only on mainnet: testnet's rent lasts days, so it would never stop alerting.
    this.escrowCode =
      config.get<string>('stellar.network') === 'mainnet'
        ? {
            deployer: config.getOrThrow<string>('trustlessWork.deployerContractId'),
            wasmHash: config.getOrThrow<string>('trustlessWork.escrowWasmHash'),
          }
        : null;
  }

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test' || process.env.PLATFORM_MONITOR === 'off') return;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    this.timer.unref();
    void this.tick();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    try {
      await this.checkOperations();
      if (this.polls++ % BALANCE_EVERY === 0) {
        await this.checkBalance();
        await this.checkFundingWallet();
        if (Date.now() - this.lastRentCheck > DAY_MS) await this.checkEscrowCodeRent();
      }
    } catch (error) {
      this.logger.warn(`Could not check the platform account: ${String(error)}`);
    }
  }

  /**
   * Looks at the operations since the last check and alerts on each one the
   * platform account sent that Pocket did not record. The first call only
   * finds where the history ends today. Returns how many were unrecorded.
   */
  async checkOperations(): Promise<number> {
    const account = this.stellar.platformAddress;
    if (this.cursor === null) {
      const latest = await this.horizon
        .operations()
        .forAccount(account)
        .order('desc')
        .limit(1)
        .call();
      this.cursor = latest.records[0]?.paging_token ?? '0';
      return 0;
    }

    let unrecorded = 0;
    for (;;) {
      const page = await this.horizon
        .operations()
        .forAccount(account)
        .cursor(this.cursor)
        .order('asc')
        .limit(PAGE)
        .call();
      for (const operation of page.records) {
        this.cursor = operation.paging_token;
        // Payments others send to the account are not the key at work.
        if (operation.source_account !== account) continue;
        const known = await this.prisma.chainOperation.findUnique({
          where: { txHash: operation.transaction_hash },
          select: { id: true },
        });
        if (!known) {
          unrecorded++;
          securityEvent(
            'unrecorded_platform_operation',
            {
              account,
              txHash: operation.transaction_hash,
              type: operation.type,
              at: operation.created_at,
            },
            'alert',
          );
        }
      }
      if (page.records.length < PAGE) return unrecorded;
    }
  }

  /**
   * Alerts when the XLM left for fees falls under the threshold, and when the
   * account no longer trusts USDC. Pocket's fee is paid to this account in
   * USDC on every release and resolution, so without the trustline the
   * escrow cannot pay it and those steps fail.
   */
  async checkBalance(): Promise<number> {
    const account = await this.horizon.loadAccount(this.stellar.platformAddress);
    const xlm = freeXlm(account);
    if (xlm < this.minXlm && Date.now() - this.lastLowBalanceAlert > REALERT_MS) {
      this.lastLowBalanceAlert = Date.now();
      securityEvent(
        'platform_balance_low',
        { account: this.stellar.platformAddress, xlm, threshold: this.minXlm },
        'alert',
      );
    }
    const trustsUsdc = account.balances.some(
      (balance) =>
        'asset_code' in balance &&
        balance.asset_code === 'USDC' &&
        balance.asset_issuer === this.stellar.usdcIssuer,
    );
    if (!trustsUsdc && Date.now() - this.lastTrustlineAlert > REALERT_MS) {
      this.lastTrustlineAlert = Date.now();
      securityEvent(
        'platform_usdc_trustline_missing',
        { account: this.stellar.platformAddress, issuer: this.stellar.usdcIssuer },
        'alert',
      );
    }
    return xlm;
  }

  /**
   * Alerts when the Pollar funding wallet is running out. Every new account
   * gets its first XLM from it, so once it is empty new users get a wallet
   * that cannot enable USDC, and nobody hears about it. Counts the XLM it can
   * still spend, not its balance: each wallet it activated keeps 1 XLM of it
   * locked as that wallet's reserve (on Nov 13, 14.5 of its 15.15 XLM).
   * Returns that XLM, or null when the check is off.
   */
  async checkFundingWallet(): Promise<number | null> {
    if (!this.funding) return null;
    const account = await this.horizon.loadAccount(this.funding.address);
    const xlm = freeXlm(account);
    if (xlm < this.funding.minXlm && Date.now() - this.lastFundingAlert > REALERT_MS) {
      this.lastFundingAlert = Date.now();
      securityEvent(
        'funding_wallet_low',
        {
          account: this.funding.address,
          xlm,
          threshold: this.funding.minXlm,
          newAccountsLeft: Math.floor(xlm / XLM_PER_NEW_WALLET),
        },
        'alert',
      );
    }
    return xlm;
  }

  /**
   * Alerts when the rent of Trustless Work's escrow code is running out. Once
   * it does, the network archives the code and the next deploy has to pay its
   * restore (about 33 XLM in October 2026), which the platform refuses: nobody
   * can be hired until Trustless Work restores it. Weekly from 30 days before,
   * daily in the last week. Returns the days left, or null when not watched.
   */
  async checkEscrowCodeRent(): Promise<number | null> {
    if (!this.escrowCode) return null;
    const { deployer, wasmHash } = this.escrowCode;
    const daysLeft = await this.chain.escrowRentDaysLeft(deployer, wasmHash);
    // Only a check that worked counts: a node that fails is asked again soon.
    this.lastRentCheck = Date.now();
    const every = daysLeft <= RENT_URGENT_DAYS ? DAY_MS : 7 * DAY_MS;
    if (daysLeft <= RENT_ALERT_DAYS && Date.now() - this.lastRentAlert >= every) {
      this.lastRentAlert = Date.now();
      securityEvent(
        'escrow_code_rent_low',
        {
          daysLeft,
          until: new Date(Date.now() + daysLeft * DAY_MS).toISOString().slice(0, 10),
          deployer,
          wasmHash,
          action:
            'Ask Trustless Work to extend the rent of their escrow code and deployer',
        },
        'alert',
      );
    }
    return daysLeft;
  }
}

interface ReserveFields {
  balances: Array<{ asset_type: string; balance: string; selling_liabilities?: string }>;
  subentry_count?: number;
  num_sponsoring?: number;
  num_sponsored?: number;
}

/**
 * The XLM an account can still spend: its balance less what the network keeps
 * locked, two base reserves for the account plus one per trustline or offer
 * and per entry it sponsors for others, less the entries others sponsor for
 * it, and less XLM held by open offers. Rounded to the stroop.
 */
export function freeXlm(account: ReserveFields): number {
  const native = account.balances.find((balance) => balance.asset_type === 'native');
  const balance = Number(native?.balance ?? 0);
  const held = Number(native?.selling_liabilities ?? 0);
  const entries =
    2 +
    (account.subentry_count ?? 0) +
    (account.num_sponsoring ?? 0) -
    (account.num_sponsored ?? 0);
  const free = balance - held - entries * BASE_RESERVE_XLM;
  return Math.max(0, Math.round(free * 10_000_000) / 10_000_000);
}
