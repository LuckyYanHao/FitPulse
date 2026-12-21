import { CanActivate, ExecutionContext, Injectable, createParamDecorator } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';
import { AccessTokenService } from '../../modules/auth/security/access-token.service';
import { ApiError } from '../errors/api-error';
import type { RequestWithId } from '../http/request-context';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BEARER_PREFIX = 'bearer ';

/**
 * 全局身份守卫（R-USER-001 替换 ADR-001 D4 过渡方案）：
 * - `AUTH_MODE=jwt`（生产默认）：只认 `Authorization: Bearer <access token>`，
 *   校验签名/有效期/签发方后把 userId 写入请求上下文；任何失败统一 401；
 * - `AUTH_MODE=header`：仅 development/test 可用（配置层已拦截），从 `X-User-Id` 读取 UUID，
 *   供本地联调与既有自动化测试使用；
 * - jwt 模式下**不再回退** `X-User-Id`，避免生产被身份头伪造。
 */
@Injectable()
export class IdentityGuard implements CanActivate {
  private readonly authMode: AppConfig['authMode'];

  constructor(
    config: ConfigService<AppConfig, true>,
    private readonly accessTokens: AccessTokenService,
  ) {
    this.authMode = config.get('authMode', { infer: true });
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RequestWithId>();

    if (this.authMode === 'jwt') {
      const token = readBearerToken(request.header('authorization'));
      if (!token) {
        throw ApiError.unauthenticated('缺少访问令牌');
      }
      const verified = this.accessTokens.verify(token);
      request.userId = verified.userId;
      request.authTokenId = verified.tokenId;
      return true;
    }

    const raw = request.header('x-user-id')?.trim();
    if (!raw || !UUID_PATTERN.test(raw)) {
      throw ApiError.unauthenticated();
    }

    request.userId = raw.toLowerCase();
    return true;
  }
}

function readBearerToken(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith(BEARER_PREFIX)) {
    return null;
  }
  const token = trimmed.slice(BEARER_PREFIX.length).trim();
  return token.length > 0 ? token : null;
}

/** 取当前用户 ID；未通过守卫时视为未认证（防御性兜底，正常不会触发） */
export const CurrentUserId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string => {
    const request = context.switchToHttp().getRequest<RequestWithId>();
    if (!request.userId) {
      throw ApiError.unauthenticated();
    }
    return request.userId;
  },
);
