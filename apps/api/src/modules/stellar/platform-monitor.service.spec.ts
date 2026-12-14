import type { ConfigService } from '@nestjs/config';
import * as log from '../../common/security/security-log';
import type { PrismaService } from '../../prisma/prisma.service';
import { PlatformMonitorService } from './platform-monitor.service';
import type { SorobanReader } from './soroban-reader.service';
import type { StellarService } from './stellar.service';

const PLATFORM = 'GD6GR4SHFZENIND6EIU2M4MTWNNHOGL6JC6ZUYWBPVPQUG7XDXED3FNO';
const OTHER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

/** A Horizon stand-in that serves `pages` of operations in order. */
function fakeHorizon(
  pages: object[][],
  xlm = '100',
  trustsUsdc = true,
  reserves: {
    subentry_count?: number;
    num_sponsoring?: number;
    num_sponsored?: number;
  } = {},
) {
  const queue = [...pages];
  const builder = {
    forAccount: () => builder,
    order: () => builder,
    limit: () => builder,
    cursor: () => builder,
    call: jest.fn(() => Promise.resolve({ records: queue.shift() ?? [] })),
  };
  return {
    operations: () => builder,
    loadAccount: jest.fn(() =>
      Promise.resolve({
        subentry_count: trustsUsdc ? 1 : 0,
        ...reserves,
        balances: [
          { asset_type: 'native', balance: xlm },
          ...(trustsUsdc
            ? [
                {
                  asset_type: 'credit_alphanum4',
                  asset_code: 'USDC',
                  asset_issuer: USDC_ISSUER,
                  balance: '12.5',
                },
              ]
            : []),
        ],
      }),
    ),
  };
}

const op = (token: string, txHash: string, source = PLATFORM) => ({
  paging_token: token,
  transaction_hash: txHash,
  source_account: source,
  type: 'invoke_host_function',
  created_at: '2026-09-29T00:00:00Z',
});

describe('PlatformMonitorService', () => {
  let prisma: { chainOperation: { findUnique: jest.Mock } };
  let alerts: jest.SpyInstance;
  let rentDaysLeft: jest.Mock;

  function monitor(horizon: object, settings: Record<string, unknown> = {}) {
    const values: Record<string, unknown> = { 'stellar.platformMinXlm': 20, ...settings };
    const config = {
      getOrThrow: () => 'https://horizon',
      get: (key: string) => values[key],
    };
    const service = new PlatformMonitorService(
      config as unknown as ConfigService,
      prisma as unknown as PrismaService,
      { platformAddress: PLATFORM, usdcIssuer: USDC_ISSUER } as unknown as StellarService,
      { escrowRentDaysLeft: rentDaysLeft } as unknown as SorobanReader,
    );
    (service as unknown as { horizon: object }).horizon = horizon;
    return service;
  }

  beforeEach(() => {
    prisma = {
      chainOperation: {
        findUnique: jest.fn(({ where }: { where: { txHash: string } }) =>
          Promise.resolve(where.txHash === 'recorded' ? { id: 'op-1' } : null),
        ),
      },
    };
    rentDaysLeft = jest.fn();
    alerts = jest.spyOn(log, 'securityEvent').mockImplementation(() => undefined);
  });
  afterEach(() => alerts.mockRestore());

  it('starts from where the history ends today, without alerting on the past', async () => {
    const service = monitor(fakeHorizon([[op('1', 'old-unrecorded')]]));
    await expect(service.checkOperations()).resolves.toBe(0);
    expect(alerts).not.toHaveBeenCalled();
  });

  it('alerts on a transaction of the platform that Pocket never recorded', async () => {
    const service = monitor(
      fakeHorizon([
        [op('1', 'recorded')],
        [op('2', 'recorded'), op('3', 'stolen-key'), op('4', 'gift', OTHER)],
      ]),
    );
    await service.checkOperations();
    await expect(service.checkOperations()).resolves.toBe(1);
    expect(alerts).toHaveBeenCalledTimes(1);
    expect(alerts).toHaveBeenCalledWith(
      'unrecorded_platform_operation',
      expect.objectContaining({ txHash: 'stolen-key' }),
      'alert',
    );
  });

  it('alerts once when the XLM for fees runs low, counting what it can spend', async () => {
    // 7 XLM, of which 1.5 are locked: the account and its USDC trustline.
    const service = monitor(fakeHorizon([], '7'));
    await expect(service.checkBalance()).resolves.toBe(5.5);
    await service.checkBalance();
    expect(alerts).toHaveBeenCalledTimes(1);
    expect(alerts).toHaveBeenCalledWith(
      'platform_balance_low',
      expect.objectContaining({ xlm: 5.5, threshold: 20 }),
      'alert',
    );
  });

  it('stays quiet while the balance is healthy', async () => {
    await monitor(fakeHorizon([], '250')).checkBalance();
    expect(alerts).not.toHaveBeenCalled();
  });

  it("alerts once when the account cannot receive Pocket's fee in USDC", async () => {
    const service = monitor(fakeHorizon([], '250', false));
    await service.checkBalance();
    await service.checkBalance();
    expect(alerts).toHaveBeenCalledTimes(1);
    expect(alerts).toHaveBeenCalledWith(
      'platform_usdc_trustline_missing',
      expect.objectContaining({ account: PLATFORM, issuer: USDC_ISSUER }),
      'alert',
    );
  });

  describe('the Pollar funding wallet', () => {
    const FUNDING = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
    const SETTINGS = { 'pollar.fundingAddress': FUNDING, 'pollar.fundingMinXlm': 10 };

    it('is not checked when its address is not set', async () => {
      const horizon = fakeHorizon([], '1');
      await expect(monitor(horizon).checkFundingWallet()).resolves.toBeNull();
      expect(horizon.loadAccount).not.toHaveBeenCalled();
    });

    it('alerts once when it runs low, with how many new accounts it still covers', async () => {
      const service = monitor(fakeHorizon([], '8.9'), SETTINGS);
      await expect(service.checkFundingWallet()).resolves.toBe(7.4);
      await service.checkFundingWallet();
      expect(alerts).toHaveBeenCalledTimes(1);
      expect(alerts).toHaveBeenCalledWith(
        'funding_wallet_low',
        { account: FUNDING, xlm: 7.4, threshold: 10, newAccountsLeft: 3 },
        'alert',
      );
    });

    it('stays quiet while it has enough', async () => {
      await monitor(fakeHorizon([], '40'), SETTINGS).checkFundingWallet();
      expect(alerts).not.toHaveBeenCalled();
    });

    it('counts the reserves it holds for the wallets it activated, as on Nov 13', async () => {
      // 15.148 XLM looked like plenty, but 26 sponsored reserves locked 13 of it.
      const horizon = fakeHorizon([], '15.1480514', true, { num_sponsoring: 26 });
      const service = monitor(horizon, SETTINGS);
      await expect(service.checkFundingWallet()).resolves.toBe(0.6480514);
      expect(alerts).toHaveBeenCalledWith(
        'funding_wallet_low',
        expect.objectContaining({ xlm: 0.6480514, newAccountsLeft: 0 }),
        'alert',
      );
    });
  });

  describe("the rent of Trustless Work's escrow code", () => {
    const MAINNET = { 'stellar.network': 'mainnet' };
    const DAY_MS = 24 * 60 * 60 * 1000;

    beforeEach(() => jest.useFakeTimers({ now: new Date('2027-03-11T12:00:00Z') }));
    afterEach(() => jest.useRealTimers());

    /** Runs one check a day and returns how many of them alerted. */
    async function alertsOver(days: number, from: number): Promise<number> {
      const service = monitor(fakeHorizon([]), MAINNET);
      for (let day = 0; day < days; day++) {
        rentDaysLeft.mockResolvedValueOnce(from - day);
        await service.checkEscrowCodeRent();
        jest.advanceTimersByTime(DAY_MS);
      }
      return alerts.mock.calls.length;
    }

    it('is not watched on testnet, where it only lasts days', async () => {
      const service = monitor(fakeHorizon([]), { 'stellar.network': 'testnet' });
      await expect(service.checkEscrowCodeRent()).resolves.toBeNull();
      expect(rentDaysLeft).not.toHaveBeenCalled();
    });

    it('stays quiet while more than 30 days are paid', async () => {
      await expect(alertsOver(10, 116)).resolves.toBe(0);
    });

    it('alerts 30 days before, with the date it runs out', async () => {
      await expect(alertsOver(1, 30)).resolves.toBe(1);
      expect(alerts).toHaveBeenCalledWith(
        'escrow_code_rent_low',
        expect.objectContaining({ daysLeft: 30, until: '2027-04-10' }),
        'alert',
      );
    });

    it('repeats weekly, and daily in the last week', async () => {
      // Days 30, 23, 16 and 9, then every day from 7 down to 1.
      await expect(alertsOver(30, 30)).resolves.toBe(11);
    });
  });

  describe('each round', () => {
    const round = (service: PlatformMonitorService) =>
      (service as unknown as { tick(): Promise<void> }).tick();

    it('asks for the rent once a day, and again soon when the node failed', async () => {
      jest.useFakeTimers({ now: new Date('2027-01-01T00:00:00Z') });
      try {
        const service = monitor(fakeHorizon([]), { 'stellar.network': 'mainnet' });
        rentDaysLeft.mockRejectedValueOnce(new Error('node down')).mockResolvedValue(100);
        // Rounds run every 30 seconds and the slow checks on one in twenty.
        for (let i = 0; i < 20; i++) await round(service);
        expect(rentDaysLeft).toHaveBeenCalledTimes(1);
        for (let i = 0; i < 60; i++) await round(service);
        expect(rentDaysLeft).toHaveBeenCalledTimes(2);
        jest.advanceTimersByTime(25 * 60 * 60 * 1000);
        for (let i = 0; i < 20; i++) await round(service);
        expect(rentDaysLeft).toHaveBeenCalledTimes(3);
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
