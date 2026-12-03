import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiErrorCode, LEGAL_VERSION } from '@pocket/shared';
import { StrKey } from '@stellar/stellar-sdk';
import type { User, WalletCustody } from '@prisma/client';
import { securityEvent } from '../../common/security/security-log';
import { PrismaService } from '../../prisma/prisma.service';
import type { JwtPayload } from '../../common/types/auth';
import { PollarClient, type PollarSession } from '../pollar/pollar.client';
import { PollarWalletsService } from '../pollar/pollar-wallets.service';
import { LoginDto } from './dto/login.dto';
import { PollarLoginDto } from './dto/pollar-login.dto';
import { WalletChallengeService } from './wallet-challenge.service';
import { MigratedAccountsService } from './migrated-accounts.service';

export interface LoginResult {
  accessToken: string;
  user: User;
  isNewUser: boolean;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly challenges: WalletChallengeService,
    private readonly pollar: PollarClient,
    private readonly migrated: MigratedAccountsService,
    private readonly wallets: PollarWalletsService,
  ) {}

  /**
   * Sign in with a signed wallet challenge. The first login creates the
   * account, so it must say whether the user is a startup or a specialist.
   */
  async login(dto: LoginDto, ip?: string): Promise<LoginResult> {
    const nonce = await this.challenges.verify(dto.stellarAddress, dto.signedXdr);
    if (!nonce) {
      throw new UnauthorizedException('La firma de la wallet no es válida o venció');
    }

    const existing = await this.prisma.user.findUnique({
      where: { stellarAddress: dto.stellarAddress },
    });
    if (!existing && !dto.role) {
      // The challenge is kept, so the client can resend it with a role
      // without asking the wallet to sign again.
      throw new BadRequestException({
        code: ApiErrorCode.RoleRequired,
        message: 'Elige empresa o experto para crear tu cuenta',
      });
    }
    // Also before the challenge is used, so the client can resend it.
    if (!existing) requireTerms(dto.acceptTerms);

    // Use the challenge before issuing anything: a replay racing this login
    // loses here, and never gets a token or creates an account.
    if (!(await this.challenges.consume(dto.stellarAddress, nonce))) {
      throw new UnauthorizedException('Esta firma ya se usó');
    }

    const user =
      existing ??
      (await this.prisma.user.create({
        data: {
          stellarAddress: dto.stellarAddress,
          role: dto.role!,
          ...termsAccepted(ip),
        },
      }));
    securityEvent('login', { method: 'wallet', userId: user.id, isNewUser: !existing });
    return { accessToken: await this.sign(user), user, isNewUser: !existing };
  }

  /**
   * Sign in with a Pollar session. Pollar already proved who the user is, with
   * a social or email login or with their own wallet, so there is no challenge
   * to sign here: the access token is checked against Pollar's server and the
   * wallet it reports becomes the Pocket account.
   */
  async loginWithPollar(dto: PollarLoginDto, ip?: string): Promise<LoginResult> {
    if (!this.pollar.enabled) {
      throw new ServiceUnavailableException('El inicio de sesión con Pollar no está configurado');
    }
    const session = await this.pollar.verifyToken(dto.accessToken);
    if (session.custody === 'smart' || !StrKey.isValidEd25519PublicKey(session.stellarAddress)) {
      // Escrow roles are classic Stellar accounts. A passkey smart account is a
      // contract address, and Trustless Work cannot give it a role.
      throw new BadRequestException(
        'Pocket necesita una cuenta clásica de Stellar. Inicia sesión con correo, Google o una wallet',
      );
    }

    const existing = await this.prisma.user.findFirst({
      where: {
        OR: [
          { stellarAddress: session.stellarAddress },
          { pollarUserId: session.userId },
        ],
      },
    });

    if (existing && existing.stellarAddress !== session.stellarAddress) {
      // The same Pollar account now reports another address. Changing it would
      // break every escrow the old address holds a role in.
      throw new ConflictException(
        'Esta cuenta de Pollar ya está vinculada a otra wallet en Pocket',
      );
    }
    if (
      existing &&
      existing.pollarUserId !== session.userId &&
      !sameOwnWallet(existing, session)
    ) {
      // An account of another Pollar user, or one whose wallet Pollar does not
      // hold the proof for. Pollar vouching for the address alone is not enough
      // to take it over: otherwise a Pollar bug or breach would reach accounts
      // that never signed in through it.
      throw new ConflictException(
        'Esta wallet ya tiene una cuenta en Pocket con otro inicio de sesión. Entra como lo hiciste la primera vez',
      );
    }

    if (!existing && !session.funded && session.custody !== 'external') {
      // A wallet Pollar created gets its XLM as soon as Pollar confirms who the
      // person is, before they even pick startup or specialist: by the time
      // anything needs it, it is there. In the background, so signing in stays
      // fast. A wallet the person brings is theirs to fund: Pocket pays nothing.
      void this.wallets.activateAddress(session.stellarAddress);
    }

    if (!existing) {
      // An account approved on testnet waits for this email: it arrives with
      // its role, approval and profile, on the wallet Pollar gave on mainnet.
      const claimed = await this.migrated.claim({
        email: session.email,
        stellarAddress: session.stellarAddress,
        userFields: pollarFields(session),
      });
      if (claimed) {
        securityEvent('login', { method: 'pollar', userId: claimed.id, isNewUser: true });
        return { accessToken: await this.sign(claimed), user: claimed, isNewUser: true };
      }
      if (!dto.role) {
        throw new BadRequestException({
          code: ApiErrorCode.RoleRequired,
          message: 'Elige empresa o experto para crear tu cuenta',
        });
      }
      requireTerms(dto.acceptTerms);
      const created = await this.prisma.user.create({
        data: {
          stellarAddress: session.stellarAddress,
          role: dto.role,
          ...pollarFields(session),
          ...termsAccepted(ip),
        },
      });
      // Pocket pays the wallet's XLM as soon as the person is in, so the
      // wallet is ready long before a contract needs it.
      void this.wallets.activate(created.id);
      securityEvent('login', { method: 'pollar', userId: created.id, isNewUser: true });
      return { accessToken: await this.sign(created), user: created, isNewUser: true };
    }

    const user = await this.prisma.user.update({
      where: { id: existing.id },
      data: pollarFields(session, existing),
    });
    // A wallet that is not active yet (an account from before Pocket paid on
    // sign-in, or Pollar down, or the funding wallet empty) gets another try
    // on each sign-in. In the background: Pollar can take seconds to answer,
    // and the page keeps asking for the wallet until it is ready.
    if (user.walletCustody === 'pollar' && !user.walletFundedAt) {
      void this.wallets.activate(user.id);
    }
    securityEvent('login', { method: 'pollar', userId: user.id, isNewUser: false });
    return { accessToken: await this.sign(user), user, isNewUser: false };
  }

  /**
   * End every session of the user, on every device: tokens issued before
   * carry the old version and the guard refuses them.
   */
  async logout(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });
    securityEvent('logout', { userId });
  }

  private sign(user: User): Promise<string> {
    const payload: JwtPayload = {
      sub: user.id,
      role: user.role,
      stellarAddress: user.stellarAddress,
      ver: user.tokenVersion,
    };
    return this.jwt.signAsync(payload);
  }
}

/**
 * A wallet the user holds, whose account was created with Pocket's own wallet
 * challenge before Pollar handled wallets. Pollar had this same wallet sign a
 * SEP-10 challenge, the proof Pocket's challenge asked for, so the account
 * moves to Pollar with the same address, history and money.
 */
function sameOwnWallet(
  existing: Pick<User, 'pollarUserId' | 'walletCustody'>,
  session: PollarSession,
): boolean {
  return (
    existing.pollarUserId === null &&
    existing.walletCustody === 'external' &&
    session.custody === 'external'
  );
}

/**
 * What Pocket keeps from a Pollar session. A wallet the user connected stays
 * `external`, because it can sign escrow operations; one that only signs
 * through Pollar cannot, and the rest of the app reads this to know which is
 * which.
 */
function pollarFields(
  session: PollarSession,
  existing?: Pick<User, 'walletFundedAt'>,
): {
  pollarUserId: string;
  walletCustody: WalletCustody;
  walletProvider: string | null;
  email?: string;
  walletFundedAt?: Date;
} {
  return {
    pollarUserId: session.userId,
    walletCustody: session.custody === 'external' ? 'external' : 'pollar',
    walletProvider: session.provider ?? null,
    ...(session.email ? { email: session.email } : {}),
    // Keep the first date: this is when the wallet came alive on Stellar.
    ...(session.funded && !existing?.walletFundedAt ? { walletFundedAt: new Date() } : {}),
  };
}

/**
 * A new account must accept the current Terms of Service and Privacy Policy.
 * Checked on the server: a client that skips the checkbox cannot skip this.
 */
function requireTerms(accepted: string | undefined): void {
  if (accepted !== LEGAL_VERSION) {
    throw new BadRequestException({
      code: ApiErrorCode.TermsRequired,
      message: 'Acepta los Términos y la Política de Privacidad para crear tu cuenta',
    });
  }
}

/** What Pocket keeps as proof of that acceptance. */
export function termsAccepted(ip?: string) {
  return { termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date(), termsAcceptedIp: ip ?? null };
}
