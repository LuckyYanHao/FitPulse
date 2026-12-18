/**
 * 健康画像字段口径与校验（小程序端）。
 *
 * 权威来源：docs/tech/R-PROFILE-001-profile-api.openapi.yaml（字段名/枚举/范围）
 * 与 docs/product/R-PROFILE-001-健康画像建档PRD.md（必填项/文案）。
 * 端侧只做 L1 格式校验（必填、范围、长度）；跨字段一致性、风险识别与风险码
 * 一律由服务端返回，不在端侧复算（双端同源原则）。
 */
const CONSENT_VERSIONS = {
  dataProcessingVersion: 'v1',
  sensitiveProcessingVersion: 'v1',
  guardianConsentVersion: 'v1',
};

/** PRD 13.4 统一免责文案基线（法务定稿前沿用） */
const DISCLAIMER_TEXT =
  '本产品提供的训练计划与健康建议基于你填写的信息生成，仅供健身参考，不构成医疗诊断、治疗建议或用药指导。如有疾病、伤病或不适，请咨询专业医生。';

/** 契约固定的画像免责声明（服务端未返回时的兜底） */
const PROFILE_DISCLAIMER = '本画像仅用于训练计划生成与安全提示，不构成医疗诊断或治疗建议。';

const SEX_OPTIONS = [
  { value: 'female', label: '女' },
  { value: 'male', label: '男' },
  { value: 'other', label: '其他' },
  { value: 'undisclosed', label: '不愿透露' },
];

const GOAL_OPTIONS = [
  { value: 'fat_loss', label: '减脂' },
  { value: 'muscle_gain', label: '增肌' },
  { value: 'endurance', label: '耐力提升' },
  { value: 'general_fitness', label: '综合体能' },
  { value: 'rehabilitation', label: '康复训练' },
];

const EXPERIENCE_OPTIONS = [
  { value: 'none', label: '无经验' },
  { value: 'beginner', label: '入门（不足 6 个月）' },
  { value: 'intermediate', label: '进阶（6 个月–3 年）' },
  { value: 'advanced', label: '高阶（3 年以上）' },
];

/** 慢病代码对齐服务端风险规则受控词表（risk-rules.ts CARDIOVASCULAR/METABOLIC/RESPIRATORY） */
const CONDITION_OPTIONS = [
  { value: 'hypertension', label: '高血压' },
  { value: 'coronary_heart_disease', label: '心脏病 / 冠心病' },
  { value: 'diabetes_type2', label: '2 型糖尿病' },
  { value: 'asthma', label: '哮喘' },
  { value: 'joint_disease', label: '关节疾病' },
  { value: 'osteoporosis', label: '骨质疏松' },
];

/** PRD F-HEALTH-03 心血管症状（契约 v1.1，S3 多选） */
const CARDIOVASCULAR_SYMPTOM_OPTIONS = [
  { value: 'chest_pain', label: '胸痛' },
  { value: 'chest_tightness', label: '胸闷' },
  { value: 'palpitations', label: '心悸' },
  { value: 'syncope', label: '晕厥' },
  { value: 'exertional_dyspnea', label: '运动中呼吸困难' },
];

/** PRD F-GOAL-03 目标周期（契约 v1.1，S2，枚举 4/8/12 周） */
const GOAL_CYCLE_OPTIONS = [
  { value: 4, label: '4 周' },
  { value: 8, label: '8 周' },
  { value: 12, label: '12 周' },
];

const INJURY_AREA_OPTIONS = [
  { value: 'knee', label: '膝' },
  { value: 'lower_back', label: '腰' },
  { value: 'shoulder', label: '肩' },
  { value: 'ankle', label: '踝' },
  { value: 'wrist', label: '腕' },
  { value: 'other', label: '其他' },
];

const INJURY_STATUS_OPTIONS = [
  { value: 'active', label: '未愈' },
  { value: 'recovering', label: '恢复中' },
  { value: 'resolved', label: '已愈' },
];

const PREGNANCY_OPTIONS = [
  { value: 'not_applicable', label: '不适用' },
  { value: 'pregnant', label: '孕期' },
  { value: 'postpartum', label: '产后' },
  { value: 'breastfeeding', label: '哺乳期' },
];

const SESSION_MINUTE_OPTIONS = [
  { value: 15, label: '15 分钟' },
  { value: 30, label: '30 分钟' },
  { value: 45, label: '45 分钟' },
  { value: 60, label: '60 分钟' },
  { value: 90, label: '90 分钟' },
];

function buildWeekOptions() {
  const options = [];
  for (let day = 1; day <= 7; day += 1) {
    options.push({ value: day, label: day + ' 天' });
  }
  return options;
}

/** 出生年份范围：PRD 要求年龄 12–80 岁 */
function buildYearRange(currentYear) {
  const years = [];
  for (let year = currentYear - 12; year >= currentYear - 80; year -= 1) {
    years.push(String(year));
  }
  return years;
}

const SEVERITY_META = {
  high: { label: '高风险标记', className: 'high' },
  caution: { label: '需关注', className: 'caution' },
  info: { label: '提示', className: 'info' },
};

/** 风险码中文名，仅用于列表副标题；提示正文以服务端 message 为准 */
const RISK_LABELS = {
  RISK_CARDIOVASCULAR_HISTORY: '心血管相关健康标记',
  RISK_METABOLIC_CONDITION: '代谢相关健康标记',
  RISK_RESPIRATORY_CONDITION: '呼吸系统相关健康标记',
  RISK_MUSCULOSKELETAL_INJURY: '未愈伤病标记',
  RISK_POST_SURGERY: '术后恢复期标记',
  RISK_MEDICAL_RESTRICTION: '医生限制运动标记',
  RISK_PREGNANCY_OR_POSTPARTUM: '孕期 / 产后 / 哺乳期标记',
  RISK_EATING_BEHAVIOR_SELF_REPORTED: '进食行为自述标记',
  RISK_SPECIAL_CATEGORY_PRESENT: '特殊类别健康信息标记',
  RISK_UNDERAGE: '未满 18 周岁',
  RISK_EXTREME_BMI: 'BMI 极端区间标记',
  RISK_HIGH_FREQUENCY_LOW_EXPERIENCE: '高频次 + 无经验标记',
};

function isBlank(value) {
  return value === '' || value === null || value === undefined;
}

function toNumber(value) {
  if (isBlank(value)) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function ageOf(birthYear, currentYear) {
  const year = toNumber(birthYear);
  return year === null ? null : currentYear - year;
}

function requireField(errors, key, value, message) {
  if (isBlank(value)) {
    errors[key] = message;
  }
}

function checkRange(errors, key, value, min, max, message, integerOnly) {
  if (isBlank(value)) {
    return;
  }
  const parsed = toNumber(value);
  if (parsed === null || parsed < min || parsed > max || (integerOnly && parsed % 1 !== 0)) {
    errors[key] = message;
  }
}

function validateStep1(form, currentYear) {
  const errors = {};
  requireField(errors, 'sex', form.sex, '请选择性别');
  requireField(errors, 'birthYear', form.birthYear, '请选择出生年份');
  requireField(errors, 'heightCm', form.heightCm, '请填写身高');
  requireField(errors, 'weightKg', form.weightKg, '请填写体重');

  const age = ageOf(form.birthYear, currentYear);
  if (age !== null && (age < 12 || age > 80)) {
    errors.birthYear = '请输入 12–80 岁之间的出生年份';
  }
  checkRange(errors, 'heightCm', form.heightCm, 120, 230, '身高应在 120–230cm 之间，请确认');
  checkRange(errors, 'weightKg', form.weightKg, 30, 300, '体重应在 30–300kg 之间，请确认');

  if (!form.agreeService) {
    errors.agreeService = '请阅读并勾选同意《服务协议》与《隐私政策》';
  }
  if (!form.agreeSensitive) {
    errors.agreeSensitive = '请单独同意健康数据处理后再继续';
  }
  if (age !== null && age < 18 && !form.agreeGuardian) {
    errors.agreeGuardian = '未满 18 周岁需监护人同意';
  }

  return { errors: errors, isMinor: age !== null && age < 18, age: age };
}

function validateStep2(form) {
  const errors = {};

  if (form.healthDeclared !== 'none' && form.healthDeclared !== 'has') {
    errors.healthDeclared = '请选择「以上皆无」或填写健康史';
  }

  if (form.healthDeclared === 'has') {
    const hasContent =
      form.conditions.length > 0 ||
      form.cardiovascularSymptoms.length > 0 ||
      form.doctorRestrictionRestricted ||
      form.surgery ||
      form.injuryAreas.length > 0 ||
      !isBlank(form.medications);
    if (!hasContent) {
      errors.healthDeclared = '请至少选择一项健康史；若都没有请选择「以上皆无」';
    }
  }

  const doctorNote = (form.doctorRestrictionNote || '').trim();
  if (form.doctorRestrictionRestricted) {
    if (!doctorNote) {
      errors.doctorRestrictionNote = '请填写医生限制说明';
    } else if (doctorNote.length > 300) {
      errors.doctorRestrictionNote = '医生限制说明最多 300 字';
    }
  }

  if (form.surgery && !isBlank(form.surgeryRecencyWeeks)) {
    const weeks = toNumber(form.surgeryRecencyWeeks);
    if (weeks === null || weeks < 0 || weeks > 520 || weeks % 1 !== 0) {
      errors.surgeryRecencyWeeks = '术后周数应为 0–520 的整数';
    }
  }

  if (form.surgery && !isBlank(form.surgeryYear)) {
    const year = toNumber(form.surgeryYear);
    if (year === null || year < 1900 || year > new Date().getFullYear()) {
      errors.surgeryYear = '手术年份不合法';
    }
  }

  if (form.injuryAreas.length > 0 && isBlank(form.injuryStatus)) {
    errors.injuryStatus = '请选择伤病恢复状态';
  }

  if (!isBlank(form.medications) && form.medications.length > 80) {
    errors.medications = '用药名称最多 80 字';
  }

  if (form.sex === 'female' && isBlank(form.pregnancyStatus)) {
    errors.pregnancyStatus = '请选择孕产状态（如不适用请选择「不适用」）';
  }

  return errors;
}

function validateStep3(form) {
  const errors = {};
  requireField(errors, 'goal', form.goal, '请选择主目标');
  requireField(errors, 'goalCycleWeeks', form.goalCycleWeeks, '请选择目标周期');
  requireField(errors, 'experienceLevel', form.experienceLevel, '请选择运动基础');
  requireField(errors, 'sessionsPerWeek', form.sessionsPerWeek, '请选择每周训练天数');
  requireField(errors, 'sessionMinutes', form.sessionMinutes, '请选择单次训练时长');

  const goalCycleWeeks = toNumber(form.goalCycleWeeks);
  if (goalCycleWeeks !== null && [4, 8, 12].indexOf(goalCycleWeeks) < 0) {
    errors.goalCycleWeeks = '目标周期应为 4 / 8 / 12 周之一';
  }

  checkRange(
    errors,
    'sessionsPerWeek',
    form.sessionsPerWeek,
    1,
    7,
    '每周训练天数应为 1–7 天',
    true,
  );
  checkRange(
    errors,
    'sessionMinutes',
    form.sessionMinutes,
    10,
    180,
    '单次训练时长应在 10–180 分钟之间',
    true,
  );

  checkRange(errors, 'bodyFatPct', form.bodyFatPct, 3, 70, '体脂率应在 3–70% 之间');
  checkRange(errors, 'waistCm', form.waistCm, 40, 200, '腰围应在 40–200cm 之间');
  checkRange(
    errors,
    'restingHeartRate',
    form.restingHeartRate,
    30,
    220,
    '静息心率应在 30–220 之间',
    true,
  );
  checkRange(errors, 'systolicBp', form.systolicBp, 70, 260, '收缩压应在 70–260mmHg 之间', true);
  checkRange(errors, 'diastolicBp', form.diastolicBp, 40, 160, '舒张压应在 40–160mmHg 之间', true);
  checkRange(
    errors,
    'fastingGlucoseMmol',
    form.fastingGlucoseMmol,
    2,
    30,
    '空腹血糖应在 2–30mmol/L 之间',
  );

  return errors;
}

function buildBody(form) {
  const body = {
    heightCm: round1(toNumber(form.heightCm)),
    weightKg: round1(toNumber(form.weightKg)),
  };
  const bodyFatPct = toNumber(form.bodyFatPct);
  if (bodyFatPct !== null) {
    body.bodyFatPct = round1(bodyFatPct);
  }
  const waistCm = toNumber(form.waistCm);
  if (waistCm !== null) {
    body.waistCm = round1(waistCm);
  }
  const restingHeartRate = toNumber(form.restingHeartRate);
  if (restingHeartRate !== null) {
    body.restingHeartRate = restingHeartRate;
  }
  return body;
}

/**
 * 组装 S3 健康区块。
 * forUpdate=true 时显式下发空数组 / null，按契约「整体替换」语义清空用户已撤销的健康史；
 * 否则无任何内容时返回 null（创建时不提交空对象）。
 */
function buildHealth(form, forUpdate) {
  if (!forUpdate && form.healthDeclared !== 'has' && form.sex !== 'female') {
    return null;
  }

  const health = {};
  const conditions = form.conditions.map(function (code) {
    return { code: code, status: 'active' };
  });

  if (form.surgery) {
    const surgery = { code: 'post_surgery', status: 'active' };
    const year = toNumber(form.surgeryYear);
    if (year !== null) {
      surgery.sinceYear = year;
    }
    conditions.push(surgery);
  }
  if (conditions.length > 0 || forUpdate) {
    health.conditions = conditions;
  }

  const symptoms = form.cardiovascularSymptoms.slice();
  if (symptoms.length > 0 || forUpdate) {
    health.cardiovascularSymptoms = symptoms;
  }

  if (form.doctorRestrictionRestricted) {
    health.doctorRestriction = {
      restricted: true,
      note: (form.doctorRestrictionNote || '').trim(),
    };
  } else if (forUpdate) {
    health.doctorRestriction = { restricted: false };
  }

  const surgeryRecencyWeeks = toNumber(form.surgeryRecencyWeeks);
  if (surgeryRecencyWeeks !== null) {
    health.surgeryRecencyWeeks = surgeryRecencyWeeks;
  } else if (forUpdate) {
    health.surgeryRecencyWeeks = null;
  }

  if (form.injuryAreas.length > 0 || forUpdate) {
    health.injuries = form.injuryAreas.map(function (area) {
      return {
        area: area,
        code: 'sports_injury',
        status: form.injuryStatus || 'active',
      };
    });
  }

  if (!isBlank(form.medications)) {
    health.medications = [{ name: form.medications.trim() }];
  } else if (forUpdate) {
    health.medications = [];
  }

  const vitals = {};
  const systolicBp = toNumber(form.systolicBp);
  const diastolicBp = toNumber(form.diastolicBp);
  const fastingGlucoseMmol = toNumber(form.fastingGlucoseMmol);
  if (systolicBp !== null) {
    vitals.systolicBp = systolicBp;
  }
  if (diastolicBp !== null) {
    vitals.diastolicBp = diastolicBp;
  }
  if (fastingGlucoseMmol !== null) {
    vitals.fastingGlucoseMmol = round1(fastingGlucoseMmol);
  }
  if (Object.keys(vitals).length > 0) {
    health.vitals = vitals;
  } else if (forUpdate) {
    health.vitals = null;
  }

  if (form.sex === 'female' && !isBlank(form.pregnancyStatus)) {
    health.reproductive = { pregnancyStatus: form.pregnancyStatus };
  } else if (forUpdate) {
    health.reproductive = null;
  }

  if (form.eatingDisorder) {
    health.eatingBehavior = { selfReportedDisorder: true };
  } else if (forUpdate) {
    health.eatingBehavior = null;
  }

  return Object.keys(health).length > 0 ? health : null;
}

function buildConsent(form) {
  const consent = { dataProcessingVersion: CONSENT_VERSIONS.dataProcessingVersion };
  if (form.agreeSensitive) {
    consent.sensitiveProcessingVersion = CONSENT_VERSIONS.sensitiveProcessingVersion;
  }
  if (form.agreeGuardian) {
    consent.guardianConsentVersion = CONSENT_VERSIONS.guardianConsentVersion;
  }
  return consent;
}

function buildBasePayload(form) {
  const payload = {
    goal: form.goal,
    experienceLevel: form.experienceLevel,
    schedule: {
      sessionsPerWeek: toNumber(form.sessionsPerWeek),
      sessionMinutes: toNumber(form.sessionMinutes),
    },
    body: buildBody(form),
    demographics: {
      birthYear: toNumber(form.birthYear),
      sex: form.sex,
    },
    consent: buildConsent(form),
  };
  const goalCycleWeeks = toNumber(form.goalCycleWeeks);
  if (goalCycleWeeks !== null) {
    payload.goalCycleWeeks = goalCycleWeeks;
  }
  return payload;
}

function buildCreatePayload(form) {
  const payload = buildBasePayload(form);
  const health = buildHealth(form);
  if (health) {
    payload.health = health;
  }
  return payload;
}

/**
 * 更新（PATCH）请求体。
 * includeHealth=false 时不携带 health，避免把服务端已加密的健康史整体覆盖为空。
 */
function buildUpdatePayload(form, version, includeHealth) {
  const payload = buildBasePayload(form);
  payload.version = version;
  if (includeHealth) {
    const health = buildHealth(form, true);
    if (health) {
      payload.health = health;
    }
  }
  return payload;
}

/** 服务端字段路径 → 小程序表单字段与所属步骤 */
const FIELD_TARGETS = [
  { prefix: 'body.heightCm', step: 1, key: 'heightCm' },
  { prefix: 'body.weightKg', step: 1, key: 'weightKg' },
  { prefix: 'body.bodyFatPct', step: 3, key: 'bodyFatPct' },
  { prefix: 'body.waistCm', step: 3, key: 'waistCm' },
  { prefix: 'body.restingHeartRate', step: 3, key: 'restingHeartRate' },
  { prefix: 'demographics.birthYear', step: 1, key: 'birthYear' },
  { prefix: 'demographics.sex', step: 1, key: 'sex' },
  { prefix: 'consent.dataProcessingVersion', step: 1, key: 'agreeService' },
  { prefix: 'consent.sensitiveProcessingVersion', step: 1, key: 'agreeSensitive' },
  { prefix: 'consent.guardianConsentVersion', step: 1, key: 'agreeGuardian' },
  { prefix: 'health.doctorRestriction.note', step: 2, key: 'doctorRestrictionNote' },
  { prefix: 'health.doctorRestriction', step: 2, key: 'doctorRestrictionRestricted' },
  { prefix: 'health.surgeryRecencyWeeks', step: 2, key: 'surgeryRecencyWeeks' },
  { prefix: 'health.conditions', step: 2, key: 'conditions' },
  { prefix: 'health.cardiovascularSymptoms', step: 2, key: 'cardiovascularSymptoms' },
  { prefix: 'health.injuries', step: 2, key: 'injuryAreas' },
  { prefix: 'health.medications', step: 2, key: 'medications' },
  { prefix: 'health.reproductive', step: 2, key: 'pregnancyStatus' },
  { prefix: 'health.vitals.systolicBp', step: 3, key: 'systolicBp' },
  { prefix: 'health.vitals.diastolicBp', step: 3, key: 'diastolicBp' },
  { prefix: 'health.vitals.fastingGlucoseMmol', step: 3, key: 'fastingGlucoseMmol' },
  { prefix: 'health.eatingBehavior', step: 3, key: 'eatingDisorder' },
  { prefix: 'health', step: 2, key: 'healthDeclared' },
  { prefix: 'schedule.sessionsPerWeek', step: 3, key: 'sessionsPerWeek' },
  { prefix: 'schedule.sessionMinutes', step: 3, key: 'sessionMinutes' },
  { prefix: 'schedule', step: 3, key: 'sessionsPerWeek' },
  { prefix: 'goalCycleWeeks', step: 3, key: 'goalCycleWeeks' },
  { prefix: 'goal', step: 3, key: 'goal' },
  { prefix: 'experienceLevel', step: 3, key: 'experienceLevel' },
  { prefix: 'version', step: 3, key: '' },
];

/**
 * 将服务端 VALIDATION_ERROR / CONSENT_REQUIRED 的 details 映射为行内错误。
 * 返回 { errors, step }，step 为首个错误所在步骤（未匹配时为 null）。
 */
function mapServerDetails(details) {
  const errors = {};
  let step = null;
  const unmapped = [];
  const list = Array.isArray(details) ? details : [];

  list.forEach(function (detail) {
    const field = (detail && detail.field) || '';
    const message = (detail && detail.message) || '请检查填写内容';
    let matched = null;
    for (let index = 0; index < FIELD_TARGETS.length; index += 1) {
      const target = FIELD_TARGETS[index];
      if (
        field === target.prefix ||
        field.indexOf(target.prefix + '.') === 0 ||
        field.indexOf(target.prefix + '[') === 0
      ) {
        matched = target;
        break;
      }
    }
    if (matched) {
      if (matched.key) {
        errors[matched.key] = message;
      } else {
        errors._form = message;
      }
      if (step === null || matched.step < step) {
        step = matched.step;
      }
    } else {
      unmapped.push(message);
    }
  });

  if (unmapped.length > 0) {
    errors._form = unmapped.join('；');
  }

  return { errors: errors, step: step };
}

function labelOf(options, value) {
  for (let index = 0; index < options.length; index += 1) {
    if (options[index].value === value) {
      return options[index].label;
    }
  }
  return '—';
}

/** 掩码健康区块 → 结果页展示用摘要（不展示 S3 明文） */
function summarizeHealth(health) {
  const masked = health || {};
  const items = [];

  function pushCount(label, entry) {
    if (entry && entry.present) {
      const count = typeof entry.count === 'number' ? entry.count : 1;
      items.push({ label: label, count: count });
    }
  }

  pushCount('慢病 / 手术', masked.conditions);
  pushCount('心血管症状', masked.cardiovascularSymptoms);
  pushCount('医生运动限制', masked.doctorRestriction);
  pushCount('术后周数', masked.surgeryRecencyWeeks);
  pushCount('伤病', masked.injuries);
  pushCount('长期用药', masked.medications);
  pushCount('体征记录', masked.vitals);
  pushCount('孕产状态', masked.reproductive);
  pushCount('进食行为自述', masked.eatingBehavior);
  return items;
}

function formatDateTime(isoString) {
  if (!isoString) {
    return '—';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return date.toLocaleString('zh-CN', { hour12: false });
}

module.exports = {
  CONSENT_VERSIONS: CONSENT_VERSIONS,
  DISCLAIMER_TEXT: DISCLAIMER_TEXT,
  PROFILE_DISCLAIMER: PROFILE_DISCLAIMER,
  SEX_OPTIONS: SEX_OPTIONS,
  GOAL_OPTIONS: GOAL_OPTIONS,
  EXPERIENCE_OPTIONS: EXPERIENCE_OPTIONS,
  CONDITION_OPTIONS: CONDITION_OPTIONS,
  CARDIOVASCULAR_SYMPTOM_OPTIONS: CARDIOVASCULAR_SYMPTOM_OPTIONS,
  GOAL_CYCLE_OPTIONS: GOAL_CYCLE_OPTIONS,
  INJURY_AREA_OPTIONS: INJURY_AREA_OPTIONS,
  INJURY_STATUS_OPTIONS: INJURY_STATUS_OPTIONS,
  PREGNANCY_OPTIONS: PREGNANCY_OPTIONS,
  SESSION_MINUTE_OPTIONS: SESSION_MINUTE_OPTIONS,
  SEVERITY_META: SEVERITY_META,
  RISK_LABELS: RISK_LABELS,
  buildWeekOptions: buildWeekOptions,
  buildYearRange: buildYearRange,
  validateStep1: validateStep1,
  validateStep2: validateStep2,
  validateStep3: validateStep3,
  buildCreatePayload: buildCreatePayload,
  buildUpdatePayload: buildUpdatePayload,
  mapServerDetails: mapServerDetails,
  labelOf: labelOf,
  summarizeHealth: summarizeHealth,
  formatDateTime: formatDateTime,
};
