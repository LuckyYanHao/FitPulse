import type { ValidationError } from 'class-validator';
import { ApiError } from '../errors/api-error';
import type { ApiErrorDetail } from '../errors/api-error';

/**
 * ValidationPipe 异常工厂：把 class-validator 的错误树拍平成
 * `{ field, message }` 明细，字段路径与请求体结构一致（如 `health.conditions.0.code`）。
 */
export function validationExceptionFactory(errors: ValidationError[]): ApiError {
  const details: ApiErrorDetail[] = [];
  collect(errors, '', details);
  return ApiError.validation(details);
}

function collect(errors: ValidationError[], parentPath: string, out: ApiErrorDetail[]): void {
  for (const error of errors) {
    const path = parentPath ? `${parentPath}.${error.property}` : error.property;

    if (error.constraints) {
      const isUnknownField = Object.keys(error.constraints).includes('whitelistValidation');
      out.push({
        field: path,
        message: isUnknownField ? `不支持的字段: ${error.property}` : firstConstraint(error),
      });
    }

    if (error.children && error.children.length > 0) {
      collect(error.children, path, out);
    }
  }
}

function firstConstraint(error: ValidationError): string {
  const messages = Object.values(error.constraints ?? {});
  return messages[0] ?? '字段取值不合法';
}
