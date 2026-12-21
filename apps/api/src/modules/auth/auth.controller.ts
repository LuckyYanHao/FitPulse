import { Body, Controller, Get, Header, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { CurrentUserId, IdentityGuard } from '../../common/identity/identity.guard';
import type { RequestWithId } from '../../common/http/request-context';
import { AuthService } from './auth.service';
import type { AuthSession, AuthUserView, TokenBundle } from './auth.service';
import { LoginDto, LogoutDto, RefreshDto, RegisterDto } from './dto/auth.dto';

/**
 * 账号与会话接口（R-USER-001）。
 * - register / login / refresh / logout 为公开路由；
 * - me 需要 Bearer access token（IdentityGuard）；
 * - 所有响应禁止缓存：响应体含令牌，`Cache-Control: no-store` 必须保留。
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
}

function clientIp(request: RequestWithId): string {
  return request.ip || request.socket?.remoteAddress || 'unknown';
}
