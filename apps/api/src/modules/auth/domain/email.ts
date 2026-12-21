/** 邮箱规范化与基础校验（与 libphonenumber 等无关，仅做格式与长度约束） */
const EMAIL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const EMAIL_MAX_LENGTH = 254;

/** 统一小写并去空白；数据库唯一约束依赖小写存储，避免 A@x.com 与 a@x.com 重复注册 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return email.length <= EMAIL_MAX_LENGTH && EMAIL_PATTERN.test(email);
}

export const EMAIL_LENGTH_LIMIT = EMAIL_MAX_LENGTH;
