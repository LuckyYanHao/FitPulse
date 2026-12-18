import { CanActivate, ExecutionContext, Injectable, createParamDecorator } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';
import { ApiError } from '../errors/api-error';
import type { RequestWithId } from '../http/request-context';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 过渡身份守卫（ADR-001 D4）：
 * - `AUTH_MODE=header` 时从 `X-User-Id` 读取 UUID 作为当前用户；
 * - 其它模式（生产默认 `jwt`，尚未实现）一律 401，做到 fail-closed；
 * - 替换真实鉴权时只需改这里，controller/service 只依赖 `req.userId`。
 */
@Injectable()
export class IdentityGuard implements CanActivate {
  private readonly authMode: AppConfig['authMode'];

  constructor(config: ConfigService<AppConfig, true>) {
    this.authMode = config.get('authMode', { infer: true });
  }

  canActivate(context: ExecutionContext): boolean {
    if (this.authMode !== 'header') {
      throw ApiError.unauthenticated('鉴权方式尚未启用，服务已按最小权限拒绝访问');
    }

    const request = context.switchToHttp().getRequest<RequestWithId>();
    const raw = request.header('x-user-id')?.trim();
    if (!raw || !UUID_PATTERN.test(raw)) {
      throw ApiError.unauthenticated();
    }

    request.userId = raw.toLowerCase();
    return true;
  }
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
