import { Logger } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import { HttpException, HttpStatus } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import type { RequestWithId } from '../http/request-context';
import { ApiError } from './api-error';
import type { ApiErrorCode, ApiErrorDetail } from './api-error';
import { sanitizeForLog } from '../logging/redaction';

/** HTTP 状态到兜底错误码的映射（未显式抛 ApiError 时使用） */
const STATUS_CODE_MAP: Record<number, ApiErrorCode> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  415: 'VALIDATION_ERROR',
};

/**
 * 全局异常过滤器：所有错误统一出口，保证：
 * - 响应体结构与 OpenAPI `ErrorResponse` 一致；
 * - 不回显堆栈、SQL、健康数据与密钥；
 * - 5xx 才记 error 日志，且经过脱敏。
 */
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<RequestWithId>();
    const requestId = req.requestId ?? randomUUID();

    const { status, code, message, details } = normalize(exception);

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        `未处理异常 ${req.method} ${req.originalUrl} requestId=${requestId} detail=${sanitizeForLog(
          exception instanceof Error ? exception.message : exception,
        )}`,
      );
    }

    res.status(status).json({
      error: {
        code,
        message,
        ...(details && details.length > 0 ? { details } : {}),
        requestId,
      },
    });
  }
}

interface NormalizedError {
  status: number;
  code: ApiErrorCode;
  message: string;
  details?: ApiErrorDetail[];
}

function normalize(exception: unknown): NormalizedError {
  if (exception instanceof ApiError) {
    return {
      status: exception.getStatus(),
      code: exception.code,
      message: readableMessage(exception),
      details: exception.details,
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    return {
      status,
      code: STATUS_CODE_MAP[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'VALIDATION_ERROR'),
      message:
        status >= HttpStatus.INTERNAL_SERVER_ERROR
          ? '服务暂时不可用，请稍后重试'
          : readableMessage(exception),
    };
  }

  return { status: 500, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' };
}

function readableMessage(exception: HttpException): string {
  const response = exception.getResponse();
  if (typeof response === 'string') {
    return response;
  }
  if (typeof response === 'object' && response !== null && 'message' in response) {
    const { message } = response as { message?: unknown };
    if (typeof message === 'string') {
      return message;
    }
  }
  return exception.message;
}
