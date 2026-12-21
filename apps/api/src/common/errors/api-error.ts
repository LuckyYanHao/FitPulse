import { HttpException } from '@nestjs/common';

/**
 * 稳定错误码（与 OpenAPI `ErrorCode` 一一对应）。
 * 前端按 code 分支，禁止解析 message 文案；新增码必须同步契约。
 */
export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'CONSENT_REQUIRED'
  | 'UNAUTHENTICATED'
  | 'SENSITIVE_CONSENT_REQUIRED'
  | 'PROFILE_NOT_FOUND'
  | 'PROFILE_ALREADY_EXISTS'
  | 'VERSION_CONFLICT'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'PROFILE_INACTIVE'
  | 'PROFILE_INCOMPLETE'
  | 'GUARDIAN_CONSENT_REQUIRED'
  | 'PROFILE_CHANGED'
  | 'RISK_EVALUATION_MISSING'
  | 'GENERATION_IN_PROGRESS'
  | 'RISK_BLOCKED'
  | 'AGE_NOT_SUPPORTED'
  | 'RULESET_CHANGED'
  | 'PLAN_GENERATION_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'START_BLOCKED'
  | 'SESSION_IN_PROGRESS'
  | 'SESSION_STATE_CONFLICT'
  | 'REPLACEMENT_NOT_ALLOWED'
  | 'INTERNAL_ERROR';

export interface ApiErrorDetail {
  /** 出错字段路径，与请求体结构一致，如 `body.heightCm`、`health.conditions.0.code` */
  field: string;
  message: string;
  /** 仅 VERSION_CONFLICT 返回最新版本，便于前端重放 */
  currentVersion?: number;
  /** 仅 START_BLOCKED 返回执行准入阻断码（MEDICAL_CLEARANCE_REQUIRED 等） */
  reason?: string;
  /** 仅 SESSION_IN_PROGRESS 返回未结束会话 ID，便于端侧续训 */
  sessionId?: string;
}

/**
 * 业务异常：携带稳定错误码与字段级明细。
 * 注意：message 面向终端用户，不得包含健康数据、SQL、堆栈或密钥。
 */
export class ApiError extends HttpException {
  readonly code: ApiErrorCode;
  readonly details?: ApiErrorDetail[];

  constructor(code: ApiErrorCode, message: string, status: number, details?: ApiErrorDetail[]) {
    super({ code, message, ...(details ? { details } : {}) }, status);
    this.code = code;
    this.details = details;
  }

  static validation(details: ApiErrorDetail[]): ApiError {
    return new ApiError('VALIDATION_ERROR', '请求参数校验失败', 400, details);
  }

  static consent(field: string, message: string): ApiError {
    return new ApiError('CONSENT_REQUIRED', '缺少必要的同意记录', 400, [{ field, message }]);
  }

  static unauthenticated(message = '缺少有效的身份信息'): ApiError {
    return new ApiError('UNAUTHENTICATED', message, 401);
  }

  static sensitiveConsentRequired(): ApiError {
    return new ApiError(
      'SENSITIVE_CONSENT_REQUIRED',
      '该画像未记录敏感数据同意版本，不能返回明文',
      403,
    );
  }

  static profileNotFound(): ApiError {
    return new ApiError('PROFILE_NOT_FOUND', '未找到可访问的健康画像', 404);
  }

  static profileAlreadyExists(): ApiError {
    return new ApiError('PROFILE_ALREADY_EXISTS', '当前用户已存在健康画像，请使用更新接口', 409);
  }

  static versionConflict(currentVersion: number): ApiError {
    return new ApiError('VERSION_CONFLICT', '画像已被其他端更新，请重新读取后再提交', 409, [
      { field: 'version', message: '版本不一致', currentVersion },
    ]);
  }

  static profileInactive(): ApiError {
    return new ApiError('PROFILE_INACTIVE', '当前画像不可用，请重新建档', 409);
  }

  static profileIncomplete(fields: string[]): ApiError {
    return new ApiError(
      'PROFILE_INCOMPLETE',
      '画像信息不完整，请补全后再生成',
      409,
      fields.map((field) => ({ field, message: '缺少生成计划所需字段' })),
    );
  }

  static guardianConsentRequired(): ApiError {
    return new ApiError('GUARDIAN_CONSENT_REQUIRED', '未满 18 周岁需监护人同意', 409, [
      { field: 'consent.guardianConsentVersion', message: '缺少监护人同意版本' },
    ]);
  }

  static profileChanged(): ApiError {
    return new ApiError('PROFILE_CHANGED', '画像已更新，请刷新后重新生成', 409);
  }

  static riskEvaluationMissing(reason: string): ApiError {
    return new ApiError('RISK_EVALUATION_MISSING', '安全校验未完成，请稍后重试', 409, [
      { field: 'riskFlags', message: reason },
    ]);
  }

  static generationInProgress(): ApiError {
    return new ApiError('GENERATION_IN_PROGRESS', '计划正在生成中，请稍候', 409);
  }

  static riskBlocked(message = '当前情况暂不支持生成计划，请咨询医生'): ApiError {
    return new ApiError('RISK_BLOCKED', message, 409);
  }

  static ageNotSupported(): ApiError {
    return new ApiError('AGE_NOT_SUPPORTED', '当前年龄暂不支持生成训练计划', 409);
  }

  static rulesetChanged(): ApiError {
    return new ApiError('RULESET_CHANGED', '安全规则已更新，请重新生成计划', 409);
  }

  static planGenerationUnavailable(): ApiError {
    return new ApiError('PLAN_GENERATION_UNAVAILABLE', '计划生成暂时不可用，请稍后重试', 503);
  }

  /** 执行准入拦截：携带稳定阻断码，端侧按码引导（不解析文案） */
  static startBlocked(reasons: string[]): ApiError {
    const details = (reasons.length > 0 ? reasons : ['MEDICAL_CLEARANCE_REQUIRED']).map((reason) => ({
      field: 'startBlockReasons',
      message:
        reason === 'MEDICAL_CLEARANCE_REQUIRED'
          ? '当前画像需要先取得医疗许可，暂不能开始训练'
          : reason === 'PROFILE_CHANGED'
            ? '画像已更新，请重新生成计划后再开始'
            : '安全规则已更新，请重新生成计划后再开始',
      reason,
    }));
    return new ApiError('START_BLOCKED', '当前计划不允许开始训练', 409, details);
  }

  static sessionInProgress(sessionId: string): ApiError {
    return new ApiError('SESSION_IN_PROGRESS', '已有进行中的训练会话，请先完成或结束', 409, [
      { field: 'sessionId', message: '未结束的会话', sessionId },
    ]);
  }

  static sessionStateConflict(message = '当前会话状态不允许该操作'): ApiError {
    return new ApiError('SESSION_STATE_CONFLICT', message, 409);
  }

  static replacementNotAllowed(): ApiError {
    return new ApiError('REPLACEMENT_NOT_ALLOWED', '替换动作不在计划替代项或服务端白名单内', 409, [
      { field: 'performedExerciseId', message: '仅允许计划 alternatives 或服务端白名单动作' },
    ]);
  }
}
