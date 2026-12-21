import type { Request } from 'express';

/** 由 request-id 中间件注入；错误体、访问审计与日志统一引用该值 */
export interface RequestWithId extends Request {
  requestId?: string;
  /** 由 IdentityGuard 注入的当前用户，仅在受保护路由上存在 */
  userId?: string;
  /** access token 的 jti，用于后续审计与登出黑名单（当前仅透传） */
  authTokenId?: string;
}
