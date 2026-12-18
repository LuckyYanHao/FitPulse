// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RiskFlag } from '../api/profile';
import { ConsentDetailDialog, RiskNoticeDialog } from './ui';

const highRiskFlag: RiskFlag = {
  code: 'RISK_CARDIOVASCULAR_HISTORY',
  severity: 'high',
  message: '已记录心血管相关健康标记；在开始或加强训练前，请由专业人员评估许可。',
  requiresMedicalClearance: true,
  requiresGuardianConsent: false,
  sourceFields: ['health.conditions'],
};

afterEach(() => {
  cleanup();
});

describe('RiskNoticeDialog', () => {
  it('高危告知需主动确认后才能关闭', () => {
    const onAcknowledge = vi.fn();
    render(<RiskNoticeDialog flags={[highRiskFlag]} onAcknowledge={onAcknowledge} />);

    expect(screen.getByRole('dialog', { name: '风险告知（高危）' })).toBeTruthy();
    expect(screen.getByText(/已记录心血管相关健康标记/)).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('不构成医疗诊断');

    const confirmButton = screen.getByRole('button', {
      name: '我已知悉并继续',
    }) as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);

    fireEvent.click(screen.getByRole('checkbox', { name: /我已知悉上述风险/ }));
    expect(confirmButton.disabled).toBe(false);

    fireEvent.click(confirmButton);
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
  });
});

describe('ConsentDetailDialog', () => {
  it('展示采集目的、范围、保存期限与撤回方式', () => {
    render(<ConsentDetailDialog onAgree={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: '健康数据单独同意' })).toBeTruthy();
    expect(screen.getByText('采集目的')).toBeTruthy();
    expect(screen.getByText('保存期限')).toBeTruthy();
    expect(screen.getByText('撤回方式')).toBeTruthy();
  });

  it('同意与暂不同意分别触发回调', () => {
    const onAgree = vi.fn();
    const onClose = vi.fn();
    render(<ConsentDetailDialog onAgree={onAgree} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: '我已阅读并同意' }));
    expect(onAgree).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '暂不同意' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
