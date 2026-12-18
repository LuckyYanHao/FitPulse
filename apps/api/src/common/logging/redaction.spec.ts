import { maskId, redactForLog, sanitizeForLog } from './redaction';

describe('redaction', () => {
  it('掩码连接串凭据与长数字', () => {
    const text = sanitizeForLog(
      new Error('connect declined postgresql://fitpulse:top-secret@db:5432/fitpulse 13800000000'),
    );

    expect(text).not.toContain('top-secret');
    expect(text).not.toContain('13800000000');
    expect(text).toContain('***');
  });

  it('截断超长内容，避免日志膨胀', () => {
    expect(sanitizeForLog('a'.repeat(1000), 50)).toHaveLength(50);
  });

  it('ID 只保留首尾 4 位', () => {
    expect(maskId('11111111-1111-4111-8111-111111111111')).toBe('1111***1111');
    expect(maskId(null)).toBe('<none>');
  });

  it('结构化脱敏会隐藏健康字段与凭证字段', () => {
    const sanitized = redactForLog({
      profileId: '11111111-1111-4111-8111-111111111111',
      authorization: 'Bearer token',
      health: { conditions: [{ code: 'hypertension' }] },
      body: { weightKg: 65 },
      action: 'profile.updated',
    }) as Record<string, unknown>;

    expect(sanitized.authorization).toBe('[REDACTED]');
    expect(sanitized.health).toBe('[REDACTED]');
    expect(sanitized.body).toBe('[REDACTED]');
    expect(sanitized.action).toBe('profile.updated');
  });
});
