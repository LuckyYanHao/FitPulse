import { HttpException } from '@nestjs/common';

/**
 * 稳定错误码（与 OpenAPI `ErrorCode` 一一对应）。
 * 前端按 code 分支，禁止解析 message 文案；新增码必须同步契约。
 */
export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'CONSENT_REQUIRED'
  | 'UNAUTHENTICATED'
  | 'INVALID_CREDENTIALS'
  | 'EMAIL_ALREADY_REGISTERED'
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
  | 'SESSION_SAFETY_COOLDOWN'
  | 'SAFETY_ACK_REQUIRED'
  | 'SAFETY_EVENT_CHANGED'
  | 'RECOVERY_PLAN_UNAVAILABLE'
  | 'REPLACEMENT_NOT_ALLOWED'
  | 'CLIENT_PAYLOAD_INVALID'
  | 'EMPTY_FEEDBACK'
  | 'RECORDING_UNAVAILABLE'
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
  /** SESSION_SAFETY_COOLDOWN：冷却剩余秒数（0–24h 硬阻断） */
  retryAfterSec?: number;
  /** SESSION_SAFETY_COOLDOWN：最近一次 L3 终止的服务端时间 */
  lastSafetyStopAt?: string | null;
  /** 安全类冲突：会话当前等级与会话状态 */
  effectiveLevel?: string | null;
  sessionStatus?: string;
  safetyEventId?: string;
  /** 安全冷却窗口：0_24h / 24_72h */
  window?: string;
  /** 最近一次 L3 事件的 server_recorded_at（冷却唯一基准） */
  eventAt?: string;
  /** SAFETY_EVENT_CHANGED：当前最近 L3 事件与请求绑定事件 */
  latestSafetyEventId?: string | null;
  requestedSafetyEventId?: string;
  /** 安全处置动作：abort_session 等 */
  action?: string;
  /** 是否完成打卡（finish 命中 L3 时为 false） */
  sessionCompleted?: boolean;
  /** 事件已提交但会话更新失败，后台重试中 */
  sessionUpdatePending?: boolean;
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

  /** 登录失败统一文案：不区分「邮箱不存在」与「密码错误」，避免账号枚举 */
  static invalidCredentials(): ApiError {
    return new ApiError('INVALID_CREDENTIALS', '邮箱或密码不正确', 401);
  }

  /** 令牌无效/过期/被吊销/重放：统一 401 文案，不暴露具体原因 */
  static tokenInvalid(message = '登录状态已失效，请重新登录'): ApiError {
    return new ApiError('UNAUTHENTICATED', message, 401);
  }

  static emailAlreadyRegistered(): ApiError {
    return new ApiError('EMAIL_ALREADY_REGISTERED', '该邮箱已注册，请直接登录或使用其他邮箱', 409);
  }

  /** 登录失败限流：只返回剩余等待时间，不返回已尝试次数等可探测信息 */
  static rateLimited(retryAfterSec: number): ApiError {
    return new ApiError('RATE_LIMITED', '尝试过于频繁，请稍后再试', 429, [
      {
        field: 'retryAfterSec',
        message: '距离可再次尝试的剩余秒数',
        retryAfterSec,
      },
    ]);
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
    const details = (reasons.length > 0 ? reasons : ['MEDICAL_CLEARANCE_REQUIRED']).map(
      (reason) => ({
        field: 'startBlockReasons',
        message:
          reason === 'MEDICAL_CLEARANCE_REQUIRED'
            ? '当前画像需要先取得医疗许可，暂不能开始训练'
            : reason === 'PROFILE_CHANGED'
              ? '画像已更新，请重新生成计划后再开始'
              : reason === 'RISK_REEVALUATED_REGENERATE'
                ? '安全限制已更新，请重新生成计划后再开始'
                : '安全规则已更新，请重新生成计划后再开始',
        reason,
      }),
    );
    return new ApiError('START_BLOCKED', '当前计划不允许开始训练', 409, details);
  }

  static sessionInProgress(sessionId: string): ApiError {
    return new ApiError('SESSION_IN_PROGRESS', '已有进行中的训练会话，请先完成或结束', 409, [
      { field: 'sessionId', message: '未结束的会话', sessionId },
    ]);
  }

  static sessionStateConflict(
    message = '当前会话状态不允许该操作',
    details?: ApiErrorDetail[],
  ): ApiError {
    return new ApiError('SESSION_STATE_CONFLICT', message, 409, details);
  }

  /**
   * L3 后 0–24h：硬阻断 training 会话（PRD v0.3 §9.5.2，N-02）。
   * 基准为最近一次 L3 安全事件的 server_recorded_at，不再读会话 endedAt/abortedAt。
   */
  static safetyCooldown(input: {
    retryAfterSec: number;
    eventAt: string | null;
    eventId: string | null;
    effectiveLevel?: string | null;
  }): ApiError {
    return new ApiError(
      'SESSION_SAFETY_COOLDOWN',
      '你最近一次训练因不适终止，建议先休息；24 小时内不能开始训练',
      409,
      [
        {
          field: 'sessionSafetyCooldown',
          message: '冷却期内不可开始训练',
          reason: 'RECENT_SAFETY_STOP',
          safetyEventId: input.eventId ?? undefined,
          eventAt: input.eventAt ?? undefined,
          effectiveLevel: input.effectiveLevel ?? 'L3',
          window: '0_24h',
        },
        {
          field: 'retryAfterSec',
          message: '冷却剩余秒数',
          retryAfterSec: input.retryAfterSec,
          eventAt: input.eventAt ?? undefined,
          effectiveLevel: input.effectiveLevel ?? 'L3',
          safetyEventId: input.eventId ?? undefined,
        },
      ],
    );
  }

  /** N-03：24–72h 窗口未显式确认（缺失或 false）→ 400，不得自动重试 */
  static safetyAckRequired(input: { eventId: string; eventAt: string }): ApiError {
    return new ApiError(
      'SAFETY_ACK_REQUIRED',
      '你最近一次训练因不适终止，开始前需要确认已了解风险。',
      400,
      [
        {
          field: 'safetyStopAcknowledged',
          message: '24–72h 窗口内必须显式确认已了解风险',
          window: '24_72h',
          safetyEventId: input.eventId,
          eventAt: input.eventAt,
          reason: 'SAFETY_ACK_REQUIRED',
        },
      ],
    );
  }

  /** N-03：确认绑定的 L3 事件已不是最近事件 → 409，要求重新确认 */
  static safetyEventChanged(input: {
    latestEventId: string | null;
    requestedEventId: string;
  }): ApiError {
    return new ApiError('SAFETY_EVENT_CHANGED', '安全事件已更新，请重新确认。', 409, [
      {
        field: 'acknowledgedSafetyEventId',
        message: '确认绑定的事件已不是最近 L3 事件',
        latestSafetyEventId: input.latestEventId,
        requestedSafetyEventId: input.requestedEventId,
        reason: 'SAFETY_EVENT_CHANGED',
      },
    ]);
  }

  /** AR-07：冷却期计划中无任何合规恢复动作 → 409，仅建议休息 */
  static recoveryPlanUnavailable(): ApiError {
    return new ApiError(
      'RECOVERY_PLAN_UNAVAILABLE',
      '今日仅建议休息：计划中没有符合恢复训练安全要求的动作。',
      409,
      [
        {
          field: 'sessionType',
          message: '恢复训练动作全部被服务端裁剪，不得回退原训练',
          reason: 'RECOVERY_PLAN_UNAVAILABLE',
        },
      ],
    );
  }

  /** 端侧上传强度/组数/安全等级/画像字段等越权字段（CK-08 / RP-10） */
  static clientPayloadInvalid(fields: string[]): ApiError {
    return new ApiError(
      'CLIENT_PAYLOAD_INVALID',
      '请求包含端侧不可上传的字段',
      400,
      (fields.length > 0 ? fields : ['body']).map((field) => ({
        field,
        message: '该字段只允许服务端根据画像/计划计算',
        reason: 'RP-10',
      })),
    );
  }

  static replacementNotAllowed(reason?: string, message?: string): ApiError {
    return new ApiError('REPLACEMENT_NOT_ALLOWED', message ?? '替换动作未通过服务端安全复核', 409, [
      {
        field: 'performedExerciseId',
        message: '仅允许计划内 alternatives，且需同 pattern、器械不升档、强度不高于原动作',
        reason,
      },
    ]);
  }

  /** 记录服务不可用（fail-closed，不伪造成功） */
  static recordingUnavailable(message = '训练记录服务暂不可用，请稍后重试'): ApiError {
    return new ApiError('RECORDING_UNAVAILABLE', message, 503);
  }

  /** 空反馈：无疼痛、无 RPE、无症状时不得返回 recorded:false 假成功 */
  static emptyFeedback(): ApiError {
    return new ApiError('EMPTY_FEEDBACK', '没有可记录的反馈内容', 400, [
      {
        field: 'feedback',
        message: '至少提供 painScore、painArea、symptomCodes、sessionRpe 或 clientLevel 之一',
        reason: 'EMPTY_FEEDBACK',
      },
    ]);
  }
}
