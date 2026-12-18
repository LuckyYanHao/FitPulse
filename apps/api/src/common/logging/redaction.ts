/**
 * 日志脱敏工具（健康数据红线，ADR-001 §7）。
 *
 * 规则：
 * - 键名命中敏感词（健康史、用药、伤病、孕产、特殊类别、凭证等）时整段替换为 [REDACTED]；
 * - 字符串中的连接串凭据、长数字（手机号/证件号）打码；
 * - 限制递归深度与长度，避免日志被大对象撑爆。
 *
 * 使用约束：S3/S4 明文**不得**进入日志，本工具只是最后一道兜底，业务代码不应把明文传给日志。
 */
const SENSITIVE_KEY_PATTERN =
  /(auth|cookie|password|secret|token|api[-_]?key|encryption|consent|note|medication|condition|injur|pregnan|reproductive|eating|special|health|sensitive|payload|birth|weight|height|body|waist|heart|profile_?id)/i;

const CONNECTION_STRING_PATTERN = /((?:postgres(?:ql)?|rediss?):\/\/)[^\s]+/gi;
const LONG_DIGITS_PATTERN = /\b\d{11,}\b/g;

export function sanitizeForLog(value: unknown, maxLength = 300): string {
  const text =
    value instanceof Error
      ? value.message || value.name
      : typeof value === 'string'
        ? value
        : safeJson(value);
  return text
    .replace(CONNECTION_STRING_PATTERN, '$1***')
    .replace(LONG_DIGITS_PATTERN, '***')
    .slice(0, maxLength);
}

/** 用户/画像 ID 只保留首尾各 4 位，兼顾定位与最小暴露 */
export function maskId(value: string | null | undefined): string {
  if (!value) {
    return '<none>';
  }
  if (value.length <= 8) {
    return '***';
  }
  return `${value.slice(0, 4)}***${value.slice(-4)}`;
}

/** 结构化对象脱敏，供审计/调试日志使用 */
export function redactForLog(value: unknown, depth = 0): unknown {
  if (depth > 3) {
    return '[TRUNCATED]';
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactForLog(item, depth + 1));
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = SENSITIVE_KEY_PATTERN.test(key) ? '[REDACTED]' : redactForLog(item, depth + 1);
  }
  return result;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
