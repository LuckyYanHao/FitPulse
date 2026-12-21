/**
 * 密码强度策略（R-USER-001）。
 * 约束：长度 10–128；必须同时包含字母与数字；拒绝常见弱口令、纯重复字符与含邮箱账号名的密码。
 * 返回结构直接映射到统一错误体的 `details[].field`，前端可按字段展示。
 */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

export interface PasswordIssue {
  field: string;
  message: string;
}

/** 常见弱口令（小写比对）；仅作基础拦截，不替代黑名单服务 */
const COMMON_PASSWORDS = new Set([
  'password1',
  'password123',
  'password1234',
  '1234567890',
  '12345678910',
  'qwerty12345',
  'qwertyuiop1',
  'abc1234567',
  'abcd123456',
  'iloveyou123',
  'admin123456',
  'letmein12345',
  'welcome12345',
  'fitpulse123',
]);

export function checkPasswordPolicy(password: string, email?: string): PasswordIssue[] {
  const issues: PasswordIssue[] = [];
  const field = 'body.password';

  if (password.length < PASSWORD_MIN_LENGTH) {
    issues.push({ field, message: `密码至少需要 ${PASSWORD_MIN_LENGTH} 位` });
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    issues.push({ field, message: `密码不能超过 ${PASSWORD_MAX_LENGTH} 位` });
  }
  if (!/[A-Za-z]/.test(password)) {
    issues.push({ field, message: '密码必须包含至少一个字母' });
  }
  if (!/[0-9]/.test(password)) {
    issues.push({ field, message: '密码必须包含至少一个数字' });
  }

  const normalized = password.toLowerCase();
  if (COMMON_PASSWORDS.has(normalized)) {
    issues.push({ field, message: '密码过于常见，请更换' });
  }
  // 纯重复字符（如 aaaaaaaaaa / 1111111111）强度极低
  if (password.length > 0 && /^(.)\1+$/.test(password)) {
    issues.push({ field, message: '密码不能是重复的单一字符' });
  }

  if (email) {
    const localPart = email.split('@')[0]?.toLowerCase() ?? '';
    if (localPart.length >= 4 && normalized.includes(localPart)) {
      issues.push({ field, message: '密码不能包含邮箱账号名' });
    }
  }

  return issues;
}
