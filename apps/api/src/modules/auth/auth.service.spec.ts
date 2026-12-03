import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiErrorCode, LEGAL_VERSION } from '@pocket/shared';
import type { User } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { PollarClient, PollarSession } from '../pollar/pollar.client';
import type { PollarWalletsService } from '../pollar/pollar-wallets.service';
import { AuthService } from './auth.service';
import type { WalletChallengeService } from './wallet-challenge.service';
import { MigratedAccountsService } from './migrated-accounts.service';

const ADDRESS = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const OTHER_ADDRESS = 'GA47WBBZ3HFSAXVT4BIMU4TQGJCLQWCWP4LJDGAQW36HV2KL2HXLFQV3';

function makeSession(overrides: Partial<PollarSession> = {}): PollarSession {
  return {
    userId: 'usr_pollar_1',
    stellarAddress: ADDRESS,
    custody: 'internal',
    provider: 'google',
    email: 'founder@example.com',
    funded: true,
    network: 'testnet',
    ...overrides,
  };
}

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: '4f1c2a4e-1111-4b3b-9c1d-000000000001',
    stellarAddress: ADDRESS,
    role: 'startup',
    roles: [],
    activeStartupId: null,
    verificationStatus: 'not_submitted',
    walletCustody: 'external',
    walletProvider: null,
    pollarUserId: null,
    email: null,
    walletFundedAt: null,
    tokenVersion: 0,
    termsVersion: null,
    termsAcceptedAt: null,
    termsAcceptedIp: null,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('AuthService', () => {
  const jwt = new JwtService({ secret: 'test-secret' });
  let challenges: { verify: jest.Mock; consume: jest.Mock };
  let prisma: {
    user: {
      findUnique: jest.Mock;
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
  };

  let pollar: { enabled: boolean; verifyToken: jest.Mock };
  let migrated: { claim: jest.Mock };
  let wallets: { activate: jest.Mock; activateAddress: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    challenges = {
      verify: jest.fn().mockResolvedValue('nonce-1'),
      consume: jest.fn().mockResolvedValue(true),
    };
    prisma = {
      user: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
    };
    pollar = { enabled: true, verifyToken: jest.fn().mockResolvedValue(makeSession()) };
    migrated = { claim: jest.fn().mockResolvedValue(null) };
    wallets = {
      activate: jest.fn().mockResolvedValue(true),
      activateAddress: jest.fn().mockResolvedValue(true),
    };
    service = new AuthService(
      prisma as unknown as PrismaService,
      jwt,
      challenges as unknown as WalletChallengeService,
      pollar as unknown as PollarClient,
      migrated as unknown as MigratedAccountsService,
      wallets as unknown as PollarWalletsService,
    );
  });

  it('rejects an invalid signature', async () => {
    challenges.verify.mockResolvedValue(null);
    await expect(
      service.login({ stellarAddress: ADDRESS, signedXdr: 'x' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(challenges.consume).not.toHaveBeenCalled();
  });

  it('asks for a role on first login and keeps the challenge', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      service.login({ stellarAddress: ADDRESS, signedXdr: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(challenges.consume).not.toHaveBeenCalled();
  });

  it('creates the account when a role is given', async () => {
    const user = makeUser({ role: 'specialist' });
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.create.mockResolvedValue(user);

    const result = await service.login(
      { stellarAddress: ADDRESS, signedXdr: 'x', role: 'specialist', acceptTerms: LEGAL_VERSION },
      '203.0.113.7',
    );

    expect(prisma.user.create).toHaveBeenCalledWith({
      data: {
        stellarAddress: ADDRESS,
        role: 'specialist',
        termsVersion: LEGAL_VERSION,
        termsAcceptedAt: expect.any(Date),
        termsAcceptedIp: '203.0.113.7',
      },
    });
    expect(result.isNewUser).toBe(true);
    expect(challenges.consume).toHaveBeenCalledWith(ADDRESS, 'nonce-1');
  });

  it.each([
    ['without accepting the terms', undefined],
    ['accepting an old version', '2020-01-01'],
  ])('does not create an account %s, and keeps the challenge', async (_label, acceptTerms) => {
    prisma.user.findUnique.mockResolvedValue(null);
    const error = await service
      .login({ stellarAddress: ADDRESS, signedXdr: 'x', role: 'startup', acceptTerms })
      .catch((e: BadRequestException) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      code: ApiErrorCode.TermsRequired,
    });
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(challenges.consume).not.toHaveBeenCalled();
  });

  it('does not ask an existing user to accept again at login', async () => {
    prisma.user.findUnique.mockResolvedValue(makeUser());
    await expect(
      service.login({ stellarAddress: ADDRESS, signedXdr: 'x' }),
    ).resolves.toMatchObject({ isNewUser: false });
  });

  it('signs in an existing user and ignores the role field', async () => {
    const user = makeUser();
    prisma.user.findUnique.mockResolvedValue(user);

    const result = await service.login({
      stellarAddress: ADDRESS,
      signedXdr: 'x',
      role: 'specialist',
    });

    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(result.isNewUser).toBe(false);
    const claims = await jwt.verifyAsync(result.accessToken);
    expect(claims).toMatchObject({
      sub: user.id,
      role: 'startup',
      stellarAddress: ADDRESS,
    });
  });

  it('gives nothing to a replay that lost the race for the challenge', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    challenges.consume.mockResolvedValue(false);
    await expect(
      service.login({
        stellarAddress: ADDRESS,
        signedXdr: 'x',
        role: 'startup',
        acceptTerms: LEGAL_VERSION,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('puts the session version in the token', async () => {
    prisma.user.findUnique.mockResolvedValue(makeUser({ tokenVersion: 7 }));
    const result = await service.login({ stellarAddress: ADDRESS, signedXdr: 'x' });
    const claims = await jwt.verifyAsync<{ ver: number }>(result.accessToken);
    expect(claims.ver).toBe(7);
  });

  it('ends every session when the user signs out', async () => {
    await service.logout('user-1');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { tokenVersion: { increment: 1 } },
    });
  });

  describe('loginWithPollar', () => {
    it('hands over an account carried from testnet, without asking for a role', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      const carried = makeUser({ role: 'startup', verificationStatus: 'approved' });
      migrated.claim.mockResolvedValue(carried);

      const result = await service.loginWithPollar({ accessToken: 'pollar-token' });

      expect(migrated.claim).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'founder@example.com', stellarAddress: ADDRESS }),
      );
      expect(result.user).toBe(carried);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('does not look for a carried account when the user already exists', async () => {
      prisma.user.findFirst.mockResolvedValue(
        makeUser({ pollarUserId: 'usr_pollar_1', stellarAddress: ADDRESS }),
      );
      prisma.user.update.mockImplementation(({ data }: { data: Partial<User> }) =>
        Promise.resolve(makeUser(data)),
      );
      await service.loginWithPollar({ accessToken: 'pollar-token' });
      expect(migrated.claim).not.toHaveBeenCalled();
    });

    it('creates the account from the wallet Pollar reports', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.user.create.mockImplementation(({ data }: { data: Partial<User> }) =>
        Promise.resolve(makeUser(data)),
      );

      const result = await service.loginWithPollar({
        accessToken: 'pollar-token',
        role: 'specialist',
        acceptTerms: LEGAL_VERSION,
      });

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          stellarAddress: ADDRESS,
          role: 'specialist',
          termsVersion: LEGAL_VERSION,
          walletCustody: 'pollar',
          walletProvider: 'google',
          pollarUserId: 'usr_pollar_1',
          email: 'founder@example.com',
        }),
      });
      expect(result.isNewUser).toBe(true);
      // No challenge is signed on this path.
      expect(challenges.verify).not.toHaveBeenCalled();
      // The wallet gets its XLM as soon as the person is in.
      expect(wallets.activate).toHaveBeenCalledWith(result.user.id);
    });

    it('asks for a role the first time, like the wallet login does', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      pollar.verifyToken.mockResolvedValue(makeSession({ funded: false }));
      await expect(
        service.loginWithPollar({ accessToken: 'pollar-token' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.user.create).not.toHaveBeenCalled();
      // The wallet gets its XLM already, while the person picks a role.
      expect(wallets.activateAddress).toHaveBeenCalledWith(ADDRESS);
    });

    it('leaves a wallet already on the network alone at the first login', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(
        service.loginWithPollar({ accessToken: 'pollar-token' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(wallets.activateAddress).not.toHaveBeenCalled();
    });

    it('does not create a Pollar account without accepting the terms', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(
        service.loginWithPollar({ accessToken: 'pollar-token', role: 'startup' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('records a connected wallet as the user own', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.user.create.mockImplementation(({ data }: { data: Partial<User> }) =>
        Promise.resolve(makeUser(data)),
      );
      pollar.verifyToken.mockResolvedValue(
        makeSession({ custody: 'external', provider: 'freighter-native', email: undefined }),
      );

      const result = await service.loginWithPollar({
        accessToken: 'pollar-token',
        role: 'startup',
        acceptTerms: LEGAL_VERSION,
      });

      expect(result.user.walletCustody).toBe('external');
      expect(result.user.email).toBeNull();
    });

    it('refuses a passkey smart account, which cannot hold an escrow role', async () => {
      pollar.verifyToken.mockResolvedValue(
        makeSession({
          custody: 'smart',
          stellarAddress: 'CDPO6BSXSJFJOPIIBHQOPLPKTQ5TYTBAQ6ACISDL3YLDHMGATZEOBE4I',
        }),
      );
      await expect(
        service.loginWithPollar({ accessToken: 'pollar-token', role: 'startup' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses to move a Pocket account to another wallet', async () => {
      prisma.user.findFirst.mockResolvedValue(
        makeUser({ stellarAddress: OTHER_ADDRESS, pollarUserId: 'usr_pollar_1' }),
      );
      await expect(
        service.loginWithPollar({ accessToken: 'pollar-token' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('keeps the date the wallet came alive on Stellar', async () => {
      const fundedAt = new Date('2026-09-20T10:00:00.000Z');
      const user = makeUser({
        walletCustody: 'pollar',
        walletFundedAt: fundedAt,
        pollarUserId: 'usr_pollar_1',
      });
      prisma.user.findFirst.mockResolvedValue(user);
      prisma.user.update.mockResolvedValue(user);

      await service.loginWithPollar({ accessToken: 'pollar-token' });

      const data = prisma.user.update.mock.calls[0][0].data as Partial<User>;
      expect(data.walletFundedAt).toBeUndefined();
    });

    it.each([
      ['an approved account', { verificationStatus: 'approved' as const }],
      ['an account still to be verified', { verificationStatus: 'not_submitted' as const }],
    ])('activates the wallet of %s on sign-in', async (_, overrides) => {
      const user = makeUser({
        walletCustody: 'pollar',
        pollarUserId: 'usr_pollar_1',
        ...overrides,
      });
      prisma.user.findFirst.mockResolvedValue(user);
      prisma.user.update.mockResolvedValue(user);

      await service.loginWithPollar({ accessToken: 'pollar-token' });

      expect(wallets.activate).toHaveBeenCalledWith(user.id);
    });

    it('leaves a wallet that is already active alone', async () => {
      const user = makeUser({
        walletCustody: 'pollar',
        pollarUserId: 'usr_pollar_1',
        walletFundedAt: new Date(),
      });
      prisma.user.findFirst.mockResolvedValue(user);
      prisma.user.update.mockResolvedValue(user);

      await service.loginWithPollar({ accessToken: 'pollar-token' });

      expect(wallets.activate).not.toHaveBeenCalled();
    });

    it('moves an account made with a wallet challenge to Pollar when the same wallet signs in there', async () => {
      // The account was created with Pocket's own wallet challenge.
      const old = makeUser({ pollarUserId: null, walletCustody: 'external' });
      prisma.user.findFirst.mockResolvedValue(old);
      prisma.user.update.mockImplementation(({ data }: { data: Partial<User> }) =>
        Promise.resolve(makeUser({ ...old, ...data })),
      );
      pollar.verifyToken.mockResolvedValue(
        makeSession({ custody: 'external', provider: 'freighter', email: undefined }),
      );

      const result = await service.loginWithPollar({ accessToken: 'pollar-token' });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: old.id },
        data: expect.objectContaining({
          pollarUserId: 'usr_pollar_1',
          walletCustody: 'external',
          walletProvider: 'freighter',
        }),
      });
      expect(result.user.id).toBe(old.id);
      expect(result.isNewUser).toBe(false);
      expect(wallets.activate).not.toHaveBeenCalled();
    });

    it('does not let a wallet Pollar holds into an account made with a wallet challenge', async () => {
      prisma.user.findFirst.mockResolvedValue(
        makeUser({ pollarUserId: null, walletCustody: 'external' }),
      );
      await expect(
        service.loginWithPollar({ accessToken: 'pollar-token' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('pays nothing to activate a new wallet the person brings', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      pollar.verifyToken.mockResolvedValue(
        makeSession({ custody: 'external', provider: 'freighter', funded: false }),
      );
      await expect(
        service.loginWithPollar({ accessToken: 'pollar-token' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(wallets.activateAddress).not.toHaveBeenCalled();
    });

    it('does not let another Pollar user into an account', async () => {
      prisma.user.findFirst.mockResolvedValue(makeUser({ pollarUserId: 'usr_someone_else' }));
      await expect(
        service.loginWithPollar({ accessToken: 'pollar-token' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses an address that is not a valid Stellar account', async () => {
      pollar.verifyToken.mockResolvedValue(makeSession({ stellarAddress: 'GNOTAREALKEY' }));
      await expect(
        service.loginWithPollar({ accessToken: 'pollar-token', role: 'startup' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('is refused when Pollar is not configured', async () => {
      pollar.enabled = false;
      await expect(
        service.loginWithPollar({ accessToken: 'pollar-token' }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(pollar.verifyToken).not.toHaveBeenCalled();
    });
  });
});
