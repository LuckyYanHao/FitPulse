import { Global, Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import { PgAuthRepository } from './persistence/pg-auth.repository';
import { AccessTokenService } from './security/access-token.service';
import { LoginRateLimiter } from './security/login-rate-limiter.service';
import { PasswordHasher } from './security/password-hasher.service';

/**
 * 全局账号模块：IdentityGuard 需要在所有受保护模块中解析 access token，
 * 因此把令牌校验与仓储端口导出为全局依赖，避免各业务模块重复 import。
 */
@Global()
@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordHasher,
    AccessTokenService,
    LoginRateLimiter,
    { provide: AuthRepository, useClass: PgAuthRepository },
  ],
  exports: [AuthService, AccessTokenService, AuthRepository],
})
export class AuthModule {}
