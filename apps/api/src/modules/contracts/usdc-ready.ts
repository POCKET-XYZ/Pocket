import { BadRequestException } from '@nestjs/common';
import { ApiErrorCode } from '@pocket/shared';
import type { AuthUser } from '../../common/types/auth';
import type { PrismaService } from '../../prisma/prisma.service';
import type { PollarWalletsService } from '../pollar/pollar-wallets.service';
import type { StellarService } from '../stellar/stellar.service';

/**
 * The wallet must exist on the network and trust USDC: to deposit, and to
 * receive the payments. A Pollar wallet that Pocket could not activate
 * before (Pollar timed out) gets another try here, and its owner never reads
 * about XLM: activating it is Pocket's job.
 */
export async function requireUsdcReady(
  deps: { stellar: StellarService; wallets: PollarWalletsService; prisma: PrismaService },
  user: Pick<AuthUser, 'sub' | 'stellarAddress'>,
): Promise<void> {
  let readiness = await deps.stellar.usdcReadiness(user.stellarAddress);
  if (readiness === 'no_account' && (await deps.wallets.activate(user.sub))) {
    readiness = await deps.stellar.usdcReadiness(user.stellarAddress);
  }
  if (readiness === 'ready') return;
  const account = await deps.prisma.user.findUnique({
    where: { id: user.sub },
    select: { walletCustody: true },
  });
  const throughPollar = account?.walletCustody === 'pollar';
  if (readiness === 'no_account') {
    throw new BadRequestException({
      code: ApiErrorCode.StellarAccountNotFound,
      message: throughPollar
        ? 'Estamos activando tu billetera. Intenta de nuevo en un minuto'
        : 'Tu wallet todavía no está activa en Stellar. Primero agrégale algo de XLM',
    });
  }
  throw new BadRequestException({
    code: ApiErrorCode.UsdcTrustlineRequired,
    // The page enables it for a Pollar wallet in the same click; this is
    // what is left when it could not.
    message: throughPollar
      ? 'Estamos preparando tu billetera para recibir USDC. Intenta de nuevo en unos segundos'
      : 'Primero habilita USDC en tu wallet',
  });
}
