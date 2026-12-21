// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileForm } from './ProfileForm';
import { createEmptyFormValues, type ProfileFormValues } from './form-model';

const currentYear = new Date().getFullYear();

function editValues(overrides: Partial<ProfileFormValues> = {}): ProfileFormValues {
  return {
    ...createEmptyFormValues(),
    sex: 'female',
    birthYear: '1996',
    heightCm: '168',
    weightKg: '62.5',
    healthNone: true,
    goal: 'fat_loss',
    goalCycleWeeks: '8',
    experienceLevel: 'beginner',
    sessionsPerWeek: '3',
    sessionMinutes: '45',
    acceptDataProcessing: true,
    acceptPrivacyPolicy: true,
    acceptSensitive: true,
    ...overrides,
  };
}

const recordedConsent = {
  dataProcessingVersion: 'v1',
  sensitiveProcessingVersion: 'v1',
  guardianConsentVersion: null,
};

function renderCreate() {
  const onSubmit = vi.fn();
  render(
    <ProfileForm
      mode="create"
      initialValues={createEmptyFormValues()}
      recordedConsent={null}
      saving={false}
      serverErrors={{}}
      onSubmit={onSubmit}
    />,
  );
  return onSubmit;
}

function passConsentStep() {
  fireEvent.click(screen.getByRole('checkbox', { name: /服务协议/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /隐私政策/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /健康数据单独同意/ }));
  fireEvent.click(screen.getByRole('button', { name: '我已阅读并同意' }));
  fireEvent.click(screen.getByRole('button', { name: '下一步' }));
}

function fillBasicsStep() {
  fireEvent.click(screen.getByRole('radio', { name: /^女/ }));
  fireEvent.change(screen.getByLabelText(/出生年份/), { target: { value: '1996' } });
  fireEvent.change(screen.getByLabelText(/身高/), { target: { value: '168' } });
  fireEvent.change(screen.getByLabelText(/体重/), { target: { value: '62.5' } });
}

beforeEach(() => {
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});

afterEach(() => {
  cleanup();
});

describe('ProfileForm 建档流程', () => {
  it('步骤文案与步骤条一致（含前置同意共 4 步）', () => {
    renderCreate();

    expect(screen.getByText(/第 1 \/ 4 步/)).toBeTruthy();
    expect(screen.getByText(/共 4 步（含前置同意）/)).toBeTruthy();
    expect(screen.queryByText(/简版共 3 步/)).toBeNull();
  });

  it('前置同意未勾选时阻断并逐项提示', () => {
    renderCreate();

    expect(screen.getByRole('heading', { name: '开始前，请完成必要同意' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));

    expect(screen.getByText('需同意《服务协议》后才能继续建档')).toBeTruthy();
    expect(screen.getByText('需同意《隐私政策》后才能继续建档')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '开始前，请完成必要同意' })).toBeTruthy();
  });

  it('健康数据同意必须经独立弹窗确认后才生效', () => {
    renderCreate();

    const sensitiveCheckbox = screen.getByRole('checkbox', {
      name: /健康数据单独同意/,
    }) as HTMLInputElement;
    fireEvent.click(sensitiveCheckbox);

    expect(screen.getByRole('dialog', { name: '健康数据单独同意' })).toBeTruthy();
    expect(sensitiveCheckbox.checked).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '我已阅读并同意' }));

    expect(sensitiveCheckbox.checked).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('基础信息缺失时行内提示且不进入下一步', () => {
    renderCreate();
    passConsentStep();

    fireEvent.click(screen.getByRole('button', { name: '下一步' }));

    expect(screen.getByText('请选择性别')).toBeTruthy();
    expect(screen.getByText('请填写出生年份')).toBeTruthy();
    expect(screen.getByText('请填写身高')).toBeTruthy();
    expect(screen.getByText('请填写体重')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '基础信息' })).toBeTruthy();
  });

  it('健康史未选择任何情况时阻断，勾选「以上皆无」后通过', () => {
    renderCreate();
    passConsentStep();
    fillBasicsStep();
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));

    expect(screen.getByRole('heading', { name: '健康史与禁忌' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    expect(screen.getByText('请选择至少一项健康情况，或勾选「以上皆无」')).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: /以上皆无/ }));
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));

    expect(screen.getByRole('heading', { name: '目标与训练安排' })).toBeTruthy();
  });

  it('目标缺失时阻断，补全后提交表单值', () => {
    const onSubmit = renderCreate();
    passConsentStep();
    fillBasicsStep();
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /以上皆无/ }));
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));

    fireEvent.click(screen.getByRole('button', { name: '完成建档' }));
    expect(screen.getByText('请选择主目标')).toBeTruthy();
    expect(screen.getByText('请选择目标周期')).toBeTruthy();
    expect(screen.getByText('请选择运动基础')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('radio', { name: /减脂/ }));
    fireEvent.change(screen.getByLabelText(/目标周期/), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText(/运动基础/), { target: { value: 'beginner' } });
    fireEvent.change(screen.getByLabelText(/每周可训练天数/), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText(/单次可用时长/), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: '完成建档' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const submitted = onSubmit.mock.calls[0]?.[0] as ProfileFormValues;
    expect(submitted.goal).toBe('fat_loss');
    expect(submitted.goalCycleWeeks).toBe('8');
    expect(submitted.healthNone).toBe(true);
    expect(submitted.acceptSensitive).toBe(true);
  });

  it('心血管症状在健康史步骤多选，并提示高危风险', () => {
    renderCreate();
    passConsentStep();
    fillBasicsStep();
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));

    fireEvent.click(screen.getByRole('checkbox', { name: '胸痛' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '运动中呼吸困难' }));

    expect(screen.getByText(/心血管症状属于高危因素/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: '胸痛' }) as HTMLInputElement).checked).toBe(true);
    expect(
      (screen.getByRole('checkbox', { name: '运动中呼吸困难' }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  it('医生限制开关展示说明输入并校验必填', () => {
    renderCreate();
    passConsentStep();
    fillBasicsStep();
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));

    fireEvent.click(screen.getByRole('checkbox', { name: /医生建议我限制运动/ }));
    expect(screen.getByRole('textbox', { name: /医生限制说明/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    expect(screen.getByText('医生限制运动时必须填写说明')).toBeTruthy();

    fireEvent.change(screen.getByRole('textbox', { name: /医生限制说明/ }), {
      target: { value: '避免跑跳与负重深蹲' },
    });
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    expect(screen.getByRole('heading', { name: '目标与训练安排' })).toBeTruthy();
  });

  it('术后周数限制在 0–520 周', () => {
    renderCreate();
    passConsentStep();
    fillBasicsStep();
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));

    fireEvent.change(screen.getByLabelText(/术后周数/), { target: { value: '521' } });
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    expect(screen.getByText('术后周数应为 0–520 的整数')).toBeTruthy();
  });
});

describe('ProfileForm 编辑态', () => {
  it('复用同一套表单，跳过前置同意并回填已有值', () => {
    render(
      <ProfileForm
        mode="edit"
        initialValues={editValues()}
        recordedConsent={recordedConsent}
        saving={false}
        serverErrors={{}}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.queryByText('开始前，请完成必要同意')).toBeNull();
    expect(screen.getByRole('heading', { name: '基础信息' })).toBeTruthy();
    expect((screen.getByLabelText(/身高/) as HTMLInputElement).value).toBe('168');
    expect(screen.getByText(/个人信息处理 v1/)).toBeTruthy();
  });

  it('未满 18 岁时展示监护人同意，未勾选阻止继续', () => {
    render(
      <ProfileForm
        mode="edit"
        initialValues={editValues({ birthYear: String(currentYear - 16) })}
        recordedConsent={recordedConsent}
        saving={false}
        serverErrors={{}}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByText('未成年人监护人同意')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    expect(screen.getByText('未满 18 岁需监护人同意后方可继续')).toBeTruthy();
  });

  it('编辑态回填医生限制说明与术后周数', () => {
    render(
      <ProfileForm
        mode="edit"
        initialValues={editValues({
          healthNone: false,
          doctorRestrictionAnswered: true,
          doctorRestricted: true,
          doctorRestrictionNote: '避免跑跳',
          surgeryRecencyWeeks: '24',
        })}
        recordedConsent={recordedConsent}
        saving={false}
        serverErrors={{}}
        onSubmit={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    expect(
      (screen.getByRole('textbox', { name: /医生限制说明/ }) as HTMLTextAreaElement).value,
    ).toBe('避免跑跳');
    expect((screen.getByLabelText(/术后周数/) as HTMLInputElement).value).toBe('24');
  });

  it('服务端字段错误自动定位到对应步骤', () => {
    render(
      <ProfileForm
        mode="edit"
        initialValues={editValues()}
        recordedConsent={recordedConsent}
        saving={false}
        serverErrors={{ 'body.heightCm': 'heightCm 必须在 120 到 230 之间' }}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByText('heightCm 必须在 120 到 230 之间')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '基础信息' })).toBeTruthy();
  });
});
