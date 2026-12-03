import { Body, Controller, HttpCode, Ip, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { ChallengeDto } from './dto/challenge.dto';
import { LoginDto } from './dto/login.dto';
import { PollarLoginDto } from './dto/pollar-login.dto';
import { WalletChallengeService } from './wallet-challenge.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import type { AuthUser } from '../../common/types/auth';
import { AUTH_RATE_LIMIT, RateLimit } from '../../common/rate-limit/rate-limit.decorator';

@ApiTags('auth')
@Public()
@RateLimit(AUTH_RATE_LIMIT)
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly challenges: WalletChallengeService,
  ) {}

  // Signing in with a wallet challenge. The web no longer offers it: every
  // wallet, the user's own included, signs in through Pollar (`pollar` below).
  // It stays for scripts and tests that sign in with a keypair, and as a way in
  // if Pollar is down.

  /** Step 1: get an unsigned transaction for the wallet to sign. */
  @Post('challenge')
  @HttpCode(200)
  challenge(@Body() dto: ChallengeDto) {
    return this.challenges.issue(dto.stellarAddress);
  }

  /** Step 2: send the signed transaction back and receive an access token. */
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto, @Ip() ip: string) {
    return this.auth.login(dto, ip);
  }

  /** End every session of the signed-in user, on every device. */
  @Public(false)
  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentUser() user: AuthUser): Promise<void> {
    await this.auth.logout(user.sub);
  }

  /**
   * Sign in with Pollar: the browser sends the session Pollar gave it and
   * Pocket checks it with Pollar before issuing its own access token.
   */
  @Post('pollar')
  @HttpCode(200)
  pollar(@Body() dto: PollarLoginDto, @Ip() ip: string) {
    return this.auth.loginWithPollar(dto, ip);
  }
}
