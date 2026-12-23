import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  AllowErasedAccount,
  CurrentUserId,
  IdentityGuard,
} from '../../common/identity/identity.guard';
import type { RequestWithId } from '../../common/http/request-context';
import { AuthService } from './auth.service';
import type { AccountErasureReceipt } from './auth.repository';
import type { AuthSession, AuthUserView, TokenBundle } from './auth.service';
import { LoginDto, LogoutDto, RefreshDto, RegisterDto } from './dto/auth.dto';

/**
 * 账号与会话接口（R-USER-001 / R-USER-002）。
 * - register / login / refresh / logout 为公开路由；
 * - me 需要 Bearer access token（IdentityGuard）；
 * - `DELETE /auth/me` 为 R-USER-002 账号注销：幂等回执，允许已注销账号用旧 token 重放
 *   （仅该路由跳过「账号仍存在」校验，保证端侧重试拿到同一回执）；
 * - 所有响应禁止缓存：响应体含令牌或注销回执，`Cache-Control: no-store` 必须保留。
 */
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  register(@Body() dto: RegisterDto): Promise<AuthSession> {
    return this.auth.register({ email: dto.email, password: dto.password });
  }

  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  login(@Body() dto: LoginDto, @Req() request: RequestWithId): Promise<AuthSession> {
    return this.auth.login({ email: dto.email, password: dto.password }, { ip: clientIp(request) });
  }

  @Post('refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  refresh(@Body() dto: RefreshDto): Promise<TokenBundle> {
    return this.auth.refresh(dto.refreshToken);
  }

  /** 幂等登出：仅凭 refresh token 即可吊销，便于 access token 已过期时仍能退出 */
  @Post('logout')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  logout(@Body() dto: LogoutDto): Promise<void> {
    return this.auth.logout(dto.refreshToken);
  }

  @Get('me')
  @UseGuards(IdentityGuard)
  @Header('Cache-Control', 'no-store')
  me(@CurrentUserId() userId: string): Promise<AuthUserView> {
    return this.auth.getCurrentUser(userId);
  }

  /**
   * 注销账号（R-USER-002 / BUG-004）：级联删除画像/计划/训练数据，吊销 refresh token 并删除账号。
   * 幂等：重复调用返回同一 `receiptId`（`erased=false`、`alreadyErased=true`）；
   * 限流：复用登录限流的滑动窗口，按账号 + IP 配额拦短时间重复发起。
   */
  @Delete('me')
  @UseGuards(IdentityGuard)
  @AllowErasedAccount()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  eraseMe(
    @CurrentUserId() userId: string,
    @Req() request: RequestWithId,
  ): Promise<AccountErasureReceipt> {
    return this.auth.eraseAccount(userId, request.requestId ?? null, {
      ip: clientIp(request),
    });
  }
}

function clientIp(request: RequestWithId): string {
  return request.ip || request.socket?.remoteAddress || 'unknown';
}
