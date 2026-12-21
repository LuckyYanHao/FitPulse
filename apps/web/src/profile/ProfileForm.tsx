import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  CardiovascularSymptom,
  ConditionStatus,
  ConsentRecord,
  ExperienceLevel,
  Goal,
  InjuryStatus,
  PregnancyStatus,
  Sex,
} from '../api/profile';
import {
  CARDIOVASCULAR_SYMPTOM_OPTIONS,
  CONDITION_STATUS_OPTIONS,
  CONSENT_COPY,
  CONSENT_VERSIONS,
  EXPERIENCE_OPTIONS,
  GOAL_CYCLE_OPTIONS,
  GOAL_OPTIONS,
  INJURY_AREA_OPTIONS,
  INJURY_STATUS_OPTIONS,
  PREGNANCY_OPTIONS,
  SENSITIVE_CONSENT_POINTS,
  SESSION_MINUTE_OPTIONS,
  SEX_OPTIONS,
  STEPS,
} from './constants';
import type { StepKey } from './constants';
import { Checkbox, RadioGroup, SelectField, TextField, fieldDomId } from './fields';
import type { ConditionDraft, InjuryDraft, MedicationDraft, ProfileFormValues } from './form-model';
import { completenessFromValues, fieldStep, isMinorBirthYear } from './form-model';
import { ConsentDetailDialog, Disclaimer } from './ui';
import type { ConsentState, FormErrors } from './validation';
import { collectWarnings, mergeConditionOptions, validateAll, validateStep } from './validation';

type Step = StepKey | 'consent';

export interface ProfileFormProps {
  mode: 'create' | 'edit';
  initialValues: ProfileFormValues;
  recordedConsent: ConsentRecord | null;
  saving: boolean;
  serverErrors: FormErrors;
  onSubmit: (values: ProfileFormValues) => void;
  onCancel?: () => void;
}

const SESSION_COUNT_OPTIONS = Array.from({ length: 7 }, (_, index) => ({
  value: String(index + 1),
  label: `${index + 1} 天`,
}));

const SESSION_MINUTE_SELECT_OPTIONS = SESSION_MINUTE_OPTIONS.map((minutes) => ({
  value: String(minutes),
  label: `${minutes} 分钟`,
}));

/**
 * 健康画像表单（建档 / 编辑复用）。
 *
 * 结构：前置同意（仅建档）+ 3 步（基础信息 / 健康史 / 目标与安排）。
 * 编辑态从第 1 步开始，同意版本只读展示；新增敏感数据时在健康史步骤补记单独同意。
 */
export function ProfileForm({
  mode,
  initialValues,
  recordedConsent,
  saving,
  serverErrors,
  onSubmit,
  onCancel,
}: ProfileFormProps) {
  const [values, setValues] = useState<ProfileFormValues>(initialValues);
  const [errors, setErrors] = useState<FormErrors>({});
  const [stepIndex, setStepIndex] = useState(0);
  const [showConsentDialog, setShowConsentDialog] = useState(false);

  const stepList = useMemo<Step[]>(
    () =>
      mode === 'create'
        ? ['consent', ...STEPS.map((step) => step.key)]
        : STEPS.map((step) => step.key),
    [mode],
  );

  const consentState: ConsentState = {
    sensitiveConsentRecorded: Boolean(recordedConsent?.sensitiveProcessingVersion),
    guardianConsentRecorded: Boolean(recordedConsent?.guardianConsentVersion),
  };

  const warnings = useMemo(() => collectWarnings(values), [values]);
  const completeness = useMemo(() => completenessFromValues(values), [values]);

  const currentStep: Step = stepList[stepIndex] ?? 'basics';

  useEffect(() => {
    if (values.sex === 'male' && values.pregnancyStatus !== '') {
      setValues((previous) => ({ ...previous, pregnancyStatus: '' }));
    }
  }, [values.sex, values.pregnancyStatus]);

  useEffect(() => {
    const keys = Object.keys(serverErrors);
    if (keys.length === 0) {
      return;
    }
    setErrors((previous) => ({ ...previous, ...serverErrors }));
    const step = fieldStep(keys[0] ?? '');
    const targetIndex = step ? stepList.indexOf(step) : -1;
    if (targetIndex >= 0) {
      setStepIndex(targetIndex);
    }
  }, [serverErrors, stepList]);

  const clearErrors = (keys: string[]) => {
    setErrors((previous) => {
      const next = { ...previous };
      let changed = false;
      for (const key of keys) {
        if (key in next) {
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  };

  const setValue = <K extends keyof ProfileFormValues>(
    key: K,
    value: ProfileFormValues[K],
    clearKeys: string[] = [],
  ) => {
    setValues((previous) => ({ ...previous, [key]: value }));
    if (clearKeys.length > 0) {
      clearErrors(clearKeys);
    }
  };

  const focusField = (key: string) => {
    setTimeout(() => {
      const element = document.getElementById(fieldDomId(key));
      if (element instanceof HTMLElement) {
        element.focus();
      }
    }, 0);
  };

  const focusFirstError = (nextErrors: FormErrors) => {
    const firstKey = Object.keys(nextErrors)[0];
    if (firstKey) {
      focusField(firstKey);
    }
  };

  const scrollTop = () => {
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const goNext = () => {
    const stepErrors = validateStep(currentStep, values, consentState);
    setErrors((previous) => ({ ...previous, ...stepErrors }));
    if (Object.keys(stepErrors).length > 0) {
      focusFirstError(stepErrors);
      return;
    }
    setStepIndex((index) => Math.min(index + 1, stepList.length - 1));
    scrollTop();
  };

  const goBack = () => {
    setStepIndex((index) => Math.max(0, index - 1));
    scrollTop();
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = validateAll(values, consentState, mode === 'create');
    if (Object.keys(result.errors).length > 0) {
      setErrors(result.errors);
      const targetIndex = stepList.indexOf(result.firstStep);
      if (targetIndex >= 0) {
        setStepIndex(targetIndex);
      }
      focusFirstError(result.errors);
      return;
    }
    onSubmit(values);
  };

  const toggleCondition = (code: string) => {
    setValues((previous) => {
      const exists = previous.conditions.some((condition) => condition.code === code);
      const conditions = exists
        ? previous.conditions.filter((condition) => condition.code !== code)
        : [
            ...previous.conditions,
            { code, status: 'active', note: '', sinceYear: null } satisfies ConditionDraft,
          ];
      return {
        ...previous,
        conditions,
        healthNone: conditions.length > 0 ? false : previous.healthNone,
      };
    });
    clearErrors(['health.conditions']);
  };

  const updateCondition = (code: string, patch: Partial<ConditionDraft>) => {
    setValues((previous) => ({
      ...previous,
      conditions: previous.conditions.map((condition) =>
        condition.code === code ? { ...condition, ...patch } : condition,
      ),
    }));
    clearErrors(['health.conditions']);
  };

  const toggleCardiovascularSymptom = (symptom: CardiovascularSymptom) => {
    setValues((previous) => {
      const exists = previous.cardiovascularSymptoms.includes(symptom);
      const cardiovascularSymptoms = exists
        ? previous.cardiovascularSymptoms.filter((item) => item !== symptom)
        : [...previous.cardiovascularSymptoms, symptom];
      return {
        ...previous,
        cardiovascularSymptoms,
        healthNone: cardiovascularSymptoms.length > 0 ? false : previous.healthNone,
      };
    });
    clearErrors(['health.cardiovascularSymptoms']);
  };

  const toggleInjury = (area: string) => {
    setValues((previous) => {
      const exists = previous.injuries.some((injury) => injury.area === area);
      const injuries = exists
        ? previous.injuries.filter((injury) => injury.area !== area)
        : [...previous.injuries, { area, status: 'active', sinceYear: null } satisfies InjuryDraft];
      return {
        ...previous,
        injuries,
        healthNone: injuries.length > 0 ? false : previous.healthNone,
      };
    });
    clearErrors(['health.injuries']);
  };

  const updateInjury = (area: string, patch: Partial<InjuryDraft>) => {
    setValues((previous) => ({
      ...previous,
      injuries: previous.injuries.map((injury) =>
        injury.area === area ? { ...injury, ...patch } : injury,
      ),
    }));
    clearErrors(['health.injuries']);
  };

  const addMedication = () => {
    setValues((previous) => ({
      ...previous,
      medications: [...previous.medications, { name: '', note: '' } satisfies MedicationDraft],
      healthNone: false,
    }));
    clearErrors(['health.medications']);
  };

  const updateMedication = (index: number, patch: Partial<MedicationDraft>) => {
    setValues((previous) => ({
      ...previous,
      medications: previous.medications.map((medication, current) =>
        current === index ? { ...medication, ...patch } : medication,
      ),
    }));
    clearErrors(['health.medications']);
  };

  const removeMedication = (index: number) => {
    setValues((previous) => ({
      ...previous,
      medications: previous.medications.filter((_, current) => current !== index),
    }));
    clearErrors(['health.medications']);
  };

  const conditionOptions = mergeConditionOptions(values.conditions);
  const isMinor = isMinorBirthYear(values.birthYear);

  const renderConsentStep = () => (
    <div className="form-section">
      <header className="form-section__head">
        <h2>开始前，请完成必要同意</h2>
        <p>
          未完成同意不会采集任何健康数据。同意记录包含版本号与时间；健康数据同意为独立同意，
          不与主协议捆绑。
        </p>
      </header>

      <div className="consent-card">
        <Checkbox
          id={fieldDomId('consent.serviceAgreement')}
          checked={values.acceptDataProcessing}
          onChange={(checked) =>
            setValue('acceptDataProcessing', checked, ['consent.serviceAgreement'])
          }
          label={CONSENT_COPY.serviceAgreement}
        />
        {errors['consent.serviceAgreement'] ? (
          <p className="field__error" role="alert">
            {errors['consent.serviceAgreement']}
          </p>
        ) : null}

        <Checkbox
          id={fieldDomId('consent.privacyPolicy')}
          checked={values.acceptPrivacyPolicy}
          onChange={(checked) =>
            setValue('acceptPrivacyPolicy', checked, ['consent.privacyPolicy'])
          }
          label={CONSENT_COPY.privacyPolicy}
        />
        {errors['consent.privacyPolicy'] ? (
          <p className="field__error" role="alert">
            {errors['consent.privacyPolicy']}
          </p>
        ) : null}
      </div>

      <div className="consent-card consent-card--sensitive">
        <h3>
          健康数据单独同意
          <span className="field__req">必需</span>
        </h3>
        <p className="muted">
          健康数据属于敏感个人信息。请在勾选前了解以下内容；你也可以拒绝，拒绝后仅能浏览基础内容。
        </p>
        <dl className="consent-points">
          {SENSITIVE_CONSENT_POINTS.map((point) => (
            <div key={point.title}>
              <dt>{point.title}</dt>
              <dd>{point.detail}</dd>
            </div>
          ))}
        </dl>
        <button type="button" className="link" onClick={() => setShowConsentDialog(true)}>
          查看完整告知
        </button>
        <Checkbox
          id={fieldDomId('consent.sensitiveProcessingVersion')}
          checked={values.acceptSensitive}
          onChange={(checked) => {
            if (checked) {
              setShowConsentDialog(true);
            } else {
              setValue('acceptSensitive', false, ['consent.sensitiveProcessingVersion']);
            }
          }}
          label={CONSENT_COPY.sensitive}
        />
        {errors['consent.sensitiveProcessingVersion'] ? (
          <p className="field__error" role="alert">
            {errors['consent.sensitiveProcessingVersion']}
          </p>
        ) : null}
      </div>

      <Disclaimer />
    </div>
  );

  const renderBasicsStep = () => (
    <div className="form-section">
      <header className="form-section__head">
        <h2>基础信息</h2>
        <p>用于计算年龄、BMI 与训练强度区间。仅采集出生年份，不采集完整生日。</p>
      </header>

      <div className="form-grid">
        <RadioGroup
          id={fieldDomId('demographics.sex')}
          name="profile-sex"
          legend="性别"
          required
          value={values.sex}
          options={SEX_OPTIONS}
          error={errors['demographics.sex']}
          onChange={(value) => setValue('sex', value as Sex, ['demographics.sex'])}
        />

        <TextField
          id={fieldDomId('demographics.birthYear')}
          label="出生年份"
          required
          type="number"
          inputMode="numeric"
          placeholder="例如 1996"
          min={1900}
          max={new Date().getFullYear()}
          value={values.birthYear}
          hint="年龄需在 12–80 岁之间；未满 18 岁需监护人同意"
          error={errors['demographics.birthYear']}
          warning={warnings['demographics.birthYear']}
          onChange={(value) => setValue('birthYear', value, ['demographics.birthYear'])}
        />

        <TextField
          id={fieldDomId('body.heightCm')}
          label="身高（cm）"
          required
          type="number"
          inputMode="decimal"
          placeholder="例如 168"
          min={120}
          max={230}
          step={0.1}
          value={values.heightCm}
          error={errors['body.heightCm']}
          onChange={(value) => setValue('heightCm', value, ['body.heightCm', 'body.weightKg'])}
        />

        <TextField
          id={fieldDomId('body.weightKg')}
          label="体重（kg）"
          required
          type="number"
          inputMode="decimal"
          placeholder="例如 62.5"
          min={30}
          max={250}
          step={0.1}
          value={values.weightKg}
          warning={warnings['body.weightKg']}
          error={errors['body.weightKg']}
          onChange={(value) => setValue('weightKg', value, ['body.weightKg'])}
        />
      </div>

      <details className="enhanced">
        <summary>增强画像（选填，可跳过）</summary>
        <p className="muted">补充体成分与静息心率可提升计划精度，不影响本次建档完成。</p>
        <div className="form-grid">
          <TextField
            id={fieldDomId('body.bodyFatPct')}
            label="体脂率（%）"
            type="number"
            inputMode="decimal"
            min={3}
            max={70}
            step={0.1}
            value={values.bodyFatPct}
            error={errors['body.bodyFatPct']}
            onChange={(value) => setValue('bodyFatPct', value, ['body.bodyFatPct'])}
          />
          <TextField
            id={fieldDomId('body.waistCm')}
            label="腰围（cm）"
            type="number"
            inputMode="decimal"
            min={40}
            max={200}
            step={0.1}
            value={values.waistCm}
            error={errors['body.waistCm']}
            onChange={(value) => setValue('waistCm', value, ['body.waistCm'])}
          />
          <TextField
            id={fieldDomId('body.restingHeartRate')}
            label="静息心率（次/分）"
            type="number"
            inputMode="numeric"
            min={30}
            max={220}
            value={values.restingHeartRate}
            warning={warnings['body.restingHeartRate']}
            error={errors['body.restingHeartRate']}
            onChange={(value) => setValue('restingHeartRate', value, ['body.restingHeartRate'])}
          />
        </div>
      </details>

      {isMinor ? (
        <div className="consent-card consent-card--warn">
          <h3>未成年人监护人同意</h3>
          <p className="muted">
            你填写的出生年份表明未满 18
            周岁。根据合规要求，需监护人同意后方可采集健康数据与生成训练计划。
          </p>
          <Checkbox
            id={fieldDomId('consent.guardianConsentVersion')}
            checked={values.acceptGuardian}
            onChange={(checked) =>
              setValue('acceptGuardian', checked, ['consent.guardianConsentVersion'])
            }
            label={CONSENT_COPY.guardian}
          />
          {errors['consent.guardianConsentVersion'] ? (
            <p className="field__error" role="alert">
              {errors['consent.guardianConsentVersion']}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const renderHealthStep = () => (
    <div className="form-section">
      <header className="form-section__head">
        <h2>健康史与禁忌</h2>
        <p>
          用于识别训练风险与禁忌动作。若没有任何情况，请勾选「以上皆无」；命中高危因素时会弹出独立告知。
        </p>
      </header>

      {consentState.sensitiveConsentRecorded || values.acceptSensitive ? (
        <p className="chip-note">健康数据单独同意：已记录 {CONSENT_VERSIONS.sensitiveProcessing}</p>
      ) : (
        <div className="consent-card consent-card--sensitive">
          <h3>
            保存健康史前需单独同意
            <span className="field__req">必需</span>
          </h3>
          <p className="muted">
            以下内容属于敏感健康信息，将以字段级加密存储，默认掩码展示，读取敏感字段会记录审计日志。
          </p>
          <button type="button" className="link" onClick={() => setShowConsentDialog(true)}>
            查看完整告知
          </button>
          <Checkbox
            id={fieldDomId('consent.sensitiveProcessingVersion-health')}
            checked={values.acceptSensitive}
            onChange={(checked) => {
              if (checked) {
                setShowConsentDialog(true);
              } else {
                setValue('acceptSensitive', false, ['consent.sensitiveProcessingVersion']);
              }
            }}
            label={CONSENT_COPY.sensitive}
          />
          {errors['consent.sensitiveProcessingVersion'] ? (
            <p className="field__error" role="alert">
              {errors['consent.sensitiveProcessingVersion']}
            </p>
          ) : null}
        </div>
      )}

      <div className="consent-card">
        <Checkbox
          id={fieldDomId('health.none')}
          checked={values.healthNone}
          onChange={(checked) => {
            if (checked) {
              setValues((previous) => ({
                ...previous,
                healthNone: true,
                conditions: [],
                injuries: [],
                medications: [],
                systolicBp: '',
                diastolicBp: '',
                fastingGlucose: '',
                pregnancyStatus: '',
                eatingDisorder: false,
                cardiovascularSymptoms: [],
                doctorRestrictionAnswered: false,
                doctorRestricted: false,
                doctorRestrictionNote: '',
                surgeryRecencyWeeks: '',
              }));
              clearErrors([
                'health.conditions',
                'health.injuries',
                'health.medications',
                'health.vitals',
                'health.reproductive',
                'health.eatingBehavior',
                'health.cardiovascularSymptoms',
                'health.doctorRestriction',
                'health.surgeryRecencyWeeks',
                'consent.sensitiveProcessingVersion',
              ]);
              return;
            }
            setValue('healthNone', false, ['health.conditions']);
          }}
          label="以上皆无（无慢病、手术、伤病、孕产或用药）"
          hint="勾选后将清空已填写的健康史细节，可随时取消勾选补充"
        />
      </div>

      {!values.healthNone ? (
        <>
          <fieldset
            className="field field--group"
            id={fieldDomId('health.cardiovascularSymptoms')}
            tabIndex={-1}
          >
            <legend className="field__label">
              心血管症状
              <span className="field__opt">多选</span>
            </legend>
            <p className="field__hint">
              运动中或日常出现以下症状请如实勾选。命中任一项会触发高危风险标记，并阻断中高强度计划。
            </p>
            <div className="check-grid">
              {CARDIOVASCULAR_SYMPTOM_OPTIONS.map((option) => (
                <Checkbox
                  key={option.value}
                  id={fieldDomId(`cardio-${option.value}`)}
                  checked={values.cardiovascularSymptoms.includes(option.value)}
                  onChange={() => toggleCardiovascularSymptom(option.value)}
                  label={option.label}
                />
              ))}
            </div>
            {errors['health.cardiovascularSymptoms'] ? (
              <p className="field__error" role="alert">
                {errors['health.cardiovascularSymptoms']}
              </p>
            ) : null}
            {warnings['health.cardiovascularSymptoms'] ? (
              <p className="field__warn">{warnings['health.cardiovascularSymptoms']}</p>
            ) : null}
          </fieldset>

          <div className="consent-card consent-card--warn">
            <Checkbox
              id={fieldDomId('health.doctorRestriction')}
              checked={values.doctorRestricted}
              onChange={(checked) => {
                setValues((previous) => ({
                  ...previous,
                  doctorRestrictionAnswered: true,
                  doctorRestricted: checked,
                  doctorRestrictionNote: checked ? previous.doctorRestrictionNote : '',
                }));
                clearErrors(['health.doctorRestriction']);
              }}
              label="医生建议我限制运动"
              hint="开启后必须填写医生限制说明；未获得医生许可前不会生成训练计划"
            />
            {values.doctorRestricted ? (
              <div className="field">
                <label
                  className="field__label"
                  htmlFor={fieldDomId('health.doctorRestriction.note')}
                >
                  医生限制说明
                  <span className="field__req">必填</span>
                </label>
                <textarea
                  id={fieldDomId('health.doctorRestriction.note')}
                  className={`input textarea${errors['health.doctorRestriction'] ? ' input--invalid' : ''}`}
                  placeholder="例如：避免跑跳、负重深蹲与高强度间歇（最多 300 字）"
                  maxLength={300}
                  value={values.doctorRestrictionNote}
                  aria-invalid={errors['health.doctorRestriction'] ? true : undefined}
                  onChange={(event) => {
                    setValue('doctorRestrictionNote', event.target.value, [
                      'health.doctorRestriction',
                    ]);
                  }}
                />
                <p className="field__hint">{values.doctorRestrictionNote.length}/300</p>
                {errors['health.doctorRestriction'] ? (
                  <p className="field__error" role="alert">
                    {errors['health.doctorRestriction']}
                  </p>
                ) : null}
                {warnings['health.doctorRestriction'] ? (
                  <p className="field__warn">{warnings['health.doctorRestriction']}</p>
                ) : null}
              </div>
            ) : null}
            {!values.doctorRestricted && errors['health.doctorRestriction'] ? (
              <p className="field__error" role="alert">
                {errors['health.doctorRestriction']}
              </p>
            ) : null}
          </div>

          <fieldset
            className="field field--group"
            id={fieldDomId('health.conditions')}
            tabIndex={-1}
          >
            <legend className="field__label">慢病史与其他健康情况</legend>
            <div className="check-grid">
              {conditionOptions.map((option) => {
                const row = values.conditions.find((item) => item.code === option.value);
                return (
                  <div key={option.value} className={`check-row${row ? ' is-checked' : ''}`}>
                    <Checkbox
                      id={fieldDomId(`condition-${option.value}`)}
                      checked={Boolean(row)}
                      onChange={() => toggleCondition(option.value)}
                      label={option.label}
                    />
                    {row ? (
                      <select
                        className="select select--mini"
                        aria-label={`${option.label} 状态`}
                        value={row.status}
                        onChange={(event) =>
                          updateCondition(option.value, {
                            status: event.target.value as ConditionStatus,
                          })
                        }
                      >
                        {CONDITION_STATUS_OPTIONS.map((status) => (
                          <option key={status.value} value={status.value}>
                            {status.label}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    {row && option.value === 'other_condition' ? (
                      <textarea
                        className="input textarea"
                        aria-label="其他慢病说明"
                        placeholder="请补充说明（最多 300 字）"
                        maxLength={300}
                        value={row.note}
                        onChange={(event) =>
                          updateCondition(option.value, { note: event.target.value })
                        }
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
            {errors['health.conditions'] ? (
              <p className="field__error" role="alert">
                {errors['health.conditions']}
              </p>
            ) : null}
            {warnings['health.conditions'] ? (
              <p className="field__warn">{warnings['health.conditions']}</p>
            ) : null}
          </fieldset>

          <fieldset className="field field--group" id={fieldDomId('health.injuries')} tabIndex={-1}>
            <legend className="field__label">
              伤病史
              <span className="field__opt">选填</span>
            </legend>
            <div className="check-grid">
              {INJURY_AREA_OPTIONS.map((option) => {
                const row = values.injuries.find((item) => item.area === option.value);
                return (
                  <div key={option.value} className={`check-row${row ? ' is-checked' : ''}`}>
                    <Checkbox
                      id={fieldDomId(`injury-${option.value}`)}
                      checked={Boolean(row)}
                      onChange={() => toggleInjury(option.value)}
                      label={option.label}
                    />
                    {row ? (
                      <select
                        className="select select--mini"
                        aria-label={`${option.label}伤病状态`}
                        value={row.status}
                        onChange={(event) =>
                          updateInjury(option.value, {
                            status: event.target.value as InjuryStatus,
                          })
                        }
                      >
                        {INJURY_STATUS_OPTIONS.map((status) => (
                          <option key={status.value} value={status.value}>
                            {status.label}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                );
              })}
            </div>
            {errors['health.injuries'] ? (
              <p className="field__error" role="alert">
                {errors['health.injuries']}
              </p>
            ) : null}
          </fieldset>

          <div className="form-grid">
            <TextField
              id={fieldDomId('health.surgeryRecencyWeeks')}
              label="术后周数（周）"
              type="number"
              inputMode="numeric"
              min={0}
              max={520}
              placeholder="例如 12"
              hint="选填；填写距离最近一次手术的周数，术后不足 6 周将触发高危标记"
              value={values.surgeryRecencyWeeks}
              warning={warnings['health.surgeryRecencyWeeks']}
              error={errors['health.surgeryRecencyWeeks']}
              onChange={(value) =>
                setValue('surgeryRecencyWeeks', value, ['health.surgeryRecencyWeeks'])
              }
            />
          </div>

          <details className="enhanced" open={values.medications.length > 0}>
            <summary>增强健康信息（选填，可跳过）</summary>
            <p className="muted">用药、体征与孕产信息用于进一步约束训练强度，可随时补全。</p>

            <div className="stack">
              <span className="field__label">
                长期用药
                <span className="field__opt">选填</span>
              </span>
              {values.medications.map((medication, index) => (
                <div className="med-row" key={`medication-${index}`}>
                  <input
                    className="input"
                    aria-label={`用药名称 ${index + 1}`}
                    placeholder="用药名称（示例占位，请勿填写真实隐私）"
                    maxLength={80}
                    value={medication.name}
                    onChange={(event) => updateMedication(index, { name: event.target.value })}
                  />
                  <input
                    className="input"
                    aria-label={`用药说明 ${index + 1}`}
                    placeholder="用法或频次（选填）"
                    maxLength={300}
                    value={medication.note}
                    onChange={(event) => updateMedication(index, { note: event.target.value })}
                  />
                  <button
                    type="button"
                    className="button button--ghost"
                    onClick={() => removeMedication(index)}
                  >
                    删除
                  </button>
                </div>
              ))}
              <button type="button" className="button button--ghost" onClick={addMedication}>
                添加用药
              </button>
              {errors['health.medications'] ? (
                <p className="field__error" role="alert">
                  {errors['health.medications']}
                </p>
              ) : null}
            </div>

            <div className="form-grid">
              <TextField
                id={fieldDomId('health.vitals.systolicBp')}
                label="收缩压（mmHg）"
                type="number"
                inputMode="numeric"
                min={70}
                max={260}
                value={values.systolicBp}
                warning={warnings['health.vitals']}
                error={errors['health.vitals']}
                onChange={(value) => setValue('systolicBp', value, ['health.vitals'])}
              />
              <TextField
                id={fieldDomId('health.vitals.diastolicBp')}
                label="舒张压（mmHg）"
                type="number"
                inputMode="numeric"
                min={40}
                max={160}
                value={values.diastolicBp}
                error={errors['health.vitals']}
                onChange={(value) => setValue('diastolicBp', value, ['health.vitals'])}
              />
              <TextField
                id={fieldDomId('health.vitals.fastingGlucose')}
                label="空腹血糖（mmol/L）"
                type="number"
                inputMode="decimal"
                min={2}
                max={30}
                step={0.1}
                value={values.fastingGlucose}
                error={errors['health.vitals']}
                onChange={(value) => setValue('fastingGlucose', value, ['health.vitals'])}
              />
            </div>

            {values.sex === 'male' ? (
              <p className="muted">男性用户不采集孕产信息。</p>
            ) : (
              <SelectField
                id={fieldDomId('health.reproductive.pregnancyStatus')}
                label="孕产状态"
                value={values.pregnancyStatus}
                options={PREGNANCY_OPTIONS}
                warning={warnings['health.reproductive']}
                error={errors['health.reproductive']}
                onChange={(value) =>
                  setValue('pregnancyStatus', value as PregnancyStatus | '', [
                    'health.reproductive',
                  ])
                }
              />
            )}

            <Checkbox
              id={fieldDomId('health.eatingBehavior')}
              checked={values.eatingDisorder}
              onChange={(checked) => setValue('eatingDisorder', checked, ['health.eatingBehavior'])}
              label="我存在进食行为方面的困扰（自述）"
              hint="仅用于安全提示，不做诊断；勾选后建议在专业人员指导下训练"
            />
            {warnings['health.eatingBehavior'] ? (
              <p className="field__warn">{warnings['health.eatingBehavior']}</p>
            ) : null}
          </details>
        </>
      ) : (
        <p className="muted">已确认「以上皆无」；如有用药或体征信息，请取消勾选后填写。</p>
      )}

      <Disclaimer />
    </div>
  );

  const renderGoalStep = () => (
    <div className="form-section">
      <header className="form-section__head">
        <h2>目标与训练安排</h2>
        <p>目标将作为计划生成的输入；命中风险标记时，高强度计划会被自动阻断。</p>
      </header>

      <RadioGroup
        id={fieldDomId('goal')}
        name="profile-goal"
        legend="主目标"
        required
        value={values.goal}
        options={GOAL_OPTIONS}
        error={errors.goal}
        warning={warnings.goal}
        onChange={(value) => setValue('goal', value as Goal, ['goal'])}
      />

      <div className="form-grid">
        <SelectField
          id={fieldDomId('goalCycleWeeks')}
          label="目标周期"
          required
          placeholder="请选择周期"
          value={values.goalCycleWeeks}
          options={GOAL_CYCLE_OPTIONS}
          hint="用于安排周期化计划，必填"
          error={errors.goalCycleWeeks}
          onChange={(value) => setValue('goalCycleWeeks', value, ['goalCycleWeeks'])}
        />

        <SelectField
          id={fieldDomId('experienceLevel')}
          label="运动基础"
          required
          placeholder="请选择运动年限"
          value={values.experienceLevel}
          options={EXPERIENCE_OPTIONS}
          hint="用于决定进阶节奏"
          error={errors.experienceLevel}
          onChange={(value) =>
            setValue('experienceLevel', value as ExperienceLevel, ['experienceLevel'])
          }
        />

        <SelectField
          id={fieldDomId('schedule.sessionsPerWeek')}
          label="每周可训练天数"
          required
          placeholder="请选择"
          value={values.sessionsPerWeek}
          options={SESSION_COUNT_OPTIONS}
          warning={warnings['schedule.sessionsPerWeek']}
          error={errors['schedule.sessionsPerWeek']}
          onChange={(value) => setValue('sessionsPerWeek', value, ['schedule.sessionsPerWeek'])}
        />

        <SelectField
          id={fieldDomId('schedule.sessionMinutes')}
          label="单次可用时长"
          required
          placeholder="请选择"
          value={values.sessionMinutes}
          options={SESSION_MINUTE_SELECT_OPTIONS}
          error={errors['schedule.sessionMinutes']}
          onChange={(value) => setValue('sessionMinutes', value, ['schedule.sessionMinutes'])}
        />
      </div>

      <div className="completeness">
        <div className="completeness__bar" aria-hidden="true">
          <span style={{ width: `${completeness.score}%` }} />
        </div>
        <p className="muted">
          画像完整度 {completeness.score} 分（必填 {completeness.requiredFilled}/
          {completeness.requiredTotal}，增强 {completeness.optionalFilled}/
          {completeness.optionalTotal}）。保存后可继续补全增强画像。
        </p>
      </div>

      <details className="contract-note">
        <summary>为什么目标周期与运动基础是必填</summary>
        <p>
          目标周期决定计划的进阶与减量节奏，运动基础决定起始强度；两项缺失时无法给出安全的强度上限，
          因此建档时要求填写。填写后仍可在本页修改并保存。
        </p>
      </details>

      <Disclaimer />
    </div>
  );

  const renderCurrentStep = () => {
    switch (currentStep) {
      case 'consent':
        return renderConsentStep();
      case 'basics':
        return renderBasicsStep();
      case 'health':
        return renderHealthStep();
      case 'goal':
        return renderGoalStep();
      default:
        return null;
    }
  };

  const isLastStep = stepIndex === stepList.length - 1;

  return (
    <form className="profile-form" onSubmit={handleSubmit} noValidate>
      {mode === 'edit' ? (
        <div className="consent-summary">
          <strong>已记录的同意</strong>
          <span>个人信息处理 {recordedConsent?.dataProcessingVersion ?? '—'}</span>
          <span>
            健康数据单独同意{' '}
            {recordedConsent?.sensitiveProcessingVersion ?? '未同意（新增健康史前需补记）'}
          </span>
          {recordedConsent?.guardianConsentVersion ? (
            <span>监护人同意 {recordedConsent.guardianConsentVersion}</span>
          ) : null}
          <p className="muted">
            同意版本不可在画像编辑页撤回；撤回入口见「隐私与授权管理」（本期未实现，见遗留项）。
          </p>
        </div>
      ) : null}

      <div className="profile-layout">
        <aside className="step-rail" aria-label="建档步骤">
          <ol>
            {stepList.map((step, index) => {
              const meta =
                step === 'consent'
                  ? { title: '前置同意', description: '服务协议、隐私政策与健康数据单独同意' }
                  : STEPS.find((item) => item.key === step);
              const className =
                index === stepIndex ? 'is-active' : index < stepIndex ? 'is-done' : '';
              return (
                <li
                  key={step}
                  className={className}
                  aria-current={index === stepIndex ? 'step' : undefined}
                >
                  <span className="step-rail__index" aria-hidden="true">
                    {index < stepIndex ? '✓' : index + 1}
                  </span>
                  <span className="step-rail__body">
                    <strong>{meta?.title ?? step}</strong>
                    <em>{meta?.description ?? ''}</em>
                  </span>
                </li>
              );
            })}
          </ol>
          <p className="muted">
            共 {stepList.length} 步（含前置同意）；健康史细节与增强字段可跳过，保存后可继续补全。
          </p>
        </aside>

        <div className="form-card">
          <div className="form-progress">
            <span>
              第 {stepIndex + 1} / {stepList.length} 步
            </span>
            <span className="muted">
              {currentStep === 'consent'
                ? '前置同意'
                : STEPS.find((s) => s.key === currentStep)?.title}
            </span>
          </div>

          {errors.form ? (
            <p className="alert alert--danger" role="alert">
              {errors.form}
            </p>
          ) : null}

          {renderCurrentStep()}

          <div className="form-actions">
            <div className="form-actions__left">
              {stepIndex > 0 ? (
                <button type="button" className="button button--ghost" onClick={goBack}>
                  上一步
                </button>
              ) : null}
            </div>
            <div className="form-actions__right">
              {onCancel ? (
                <button type="button" className="button button--ghost" onClick={onCancel}>
                  取消
                </button>
              ) : null}
              {isLastStep ? (
                <button type="submit" className="button button--primary" disabled={saving}>
                  {saving ? '保存中…' : mode === 'create' ? '完成建档' : '保存修改'}
                </button>
              ) : (
                <button type="button" className="button button--primary" onClick={goNext}>
                  下一步
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {showConsentDialog ? (
        <ConsentDetailDialog
          onAgree={() => {
            setValue('acceptSensitive', true, ['consent.sensitiveProcessingVersion']);
            setShowConsentDialog(false);
          }}
          onClose={() => setShowConsentDialog(false)}
        />
      ) : null}
    </form>
  );
}
