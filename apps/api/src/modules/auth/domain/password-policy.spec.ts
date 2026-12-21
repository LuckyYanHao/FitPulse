import { PASSWORD_MAX_LENGTH, checkPasswordPolicy } from './password-policy';

describe('密码强度策略', () => {
  const strong = 'Fitpulse!2026';

  it('合规密码返回空问题列表', () => {
    expect(checkPasswordPolicy(strong, 'user@fitpulse.test')).toEqual([]);
  });

  it('过短密码被拒绝', () => {
    const issues = checkPasswordPolicy('Ab1', 'user@fitpulse.test');

    expect(issues.map((issue) => issue.message).join('；')).toContain('至少');
  });

  it('超长密码被拒绝', () => {
    const issues = checkPasswordPolicy(
      `A1${'x'.repeat(PASSWORD_MAX_LENGTH)}`,
      'user@fitpulse.test',
    );

    expect(issues.map((issue) => issue.message).join('；')).toContain('不能超过');
  });

  it('纯字母或纯数字被拒绝', () => {
    expect(checkPasswordPolicy('onlyletters', 'user@fitpulse.test')).not.toEqual([]);
    expect(checkPasswordPolicy('12345678901', 'user@fitpulse.test')).not.toEqual([]);
  });

  it('常见弱口令被拒绝', () => {
    const issues = checkPasswordPolicy('password123', 'user@fitpulse.test');

    expect(issues.map((issue) => issue.message)).toContain('密码过于常见，请更换');
  });

  it('重复单一字符被拒绝', () => {
    const issues = checkPasswordPolicy('aaaaaaaaaa', 'user@fitpulse.test');

    expect(issues.map((issue) => issue.message)).toContain('密码不能是重复的单一字符');
  });

  it('密码包含邮箱账号名时被拒绝', () => {
    const issues = checkPasswordPolicy('Alice2026pass', 'alice2026@fitpulse.test');

    expect(issues.map((issue) => issue.message)).toContain('密码不能包含邮箱账号名');
  });

  it('所有明细统一使用 body.password 字段路径', () => {
    for (const issue of checkPasswordPolicy('abc', 'user@fitpulse.test')) {
      expect(issue.field).toBe('body.password');
    }
  });
});
