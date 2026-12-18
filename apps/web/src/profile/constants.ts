import type {
  CardiovascularSymptom,
  ConditionStatus,
  ExperienceLevel,
  Goal,
  InjuryStatus,
  PregnancyStatus,
  RiskSeverity,
  Sex,
} from '../api/profile';

/**
 * 画像页面的枚举文案与合规文案。
 *
 * 约定（与 PRD R-PROFILE-001 对齐）：
 * - 字段枚举值以 API 契约为准，这里只提供中文展示与顺序；
 * - 同意版本号暂由前端常量下发（契约未提供「当前同意版本」查询接口，见遗留项）；
 * - 免责声明与敏感数据同意文案为 PRD 13.x 的基线文案，法务定稿后统一替换。
 */

export const CONSENT_VERSIONS = {
  dataProcessing: 'v1',
  sensitiveProcessing: 'v1',
  guardian: 'v1',
} as const;

export const DISCLAIMER_TEXT =
  '本产品提供的训练计划与健康建议基于你填写的信息生成，仅供健身参考，不构成医疗诊断、治疗建议或用药指导。如有疾病、伤病或不适，请咨询专业医生。';

export const SENSITIVE_CONSENT_POINTS: ReadonlyArray<{ title: string; detail: string }> = [
  { title: '采集目的', detail: '用于生成安全、可执行的个性化训练计划，并识别训练风险。' },
  {
    title: '采集范围',
    detail: '仅采集你主动填写的健康史、用药、伤病、体征、孕产与进食行为等必要信息。',
  },
  {
    title: '使用方式',
    detail: '仅用于本产品的计划生成与安全提示，不用于模型训练，不向第三方提供。',
  },
  { title: '保存期限', detail: '账户存续期间保存；你申请删除后 24 小时内停止使用并进入删除流程。' },
  { title: '共享情况', detail: '不共享给第三方；法律法规另有要求时单独说明并隔离。' },
  {
    title: '撤回方式',
    detail: '可在隐私与授权管理中逐项撤回；撤回后停止后续处理，已生成计划停止使用该数据。',
  },
];

export const CONSENT_COPY = {
  serviceAgreement: '我已阅读并同意《服务协议》，了解本产品提供的是健身训练建议而非医疗服务。',
  privacyPolicy: '我已阅读并同意《隐私政策》，了解个人信息的收集范围、使用目的与保存期限。',
  sensitive: '我已阅读并单独同意【健康数据单独同意】，同意采集并处理我的敏感健康信息。',
  guardian: '本人未满 18 周岁，已取得监护人同意，由监护人代为确认健康数据处理与训练安排。',
} as const;

export const GOAL_OPTIONS: ReadonlyArray<{ value: Goal; label: string; hint?: string }> = [
  { value: 'fat_loss', label: '减脂' },
  { value: 'muscle_gain', label: '增肌' },
  { value: 'general_fitness', label: '塑形 / 体能提升' },
  { value: 'endurance', label: '耐力提升' },
  { value: 'rehabilitation', label: '康复训练', hint: '将触发风险复核' },
];

export const EXPERIENCE_OPTIONS: ReadonlyArray<{
  value: ExperienceLevel;
  label: string;
}> = [
  { value: 'none', label: '无运动基础' },
  { value: 'beginner', label: '入门（不足 6 个月）' },
  { value: 'intermediate', label: '进阶（6 个月 – 3 年）' },
  { value: 'advanced', label: '高级（3 年以上）' },
];

export const SEX_OPTIONS: ReadonlyArray<{ value: Sex; label: string; hint?: string }> = [
  { value: 'female', label: '女' },
  { value: 'male', label: '男' },
  { value: 'other', label: '其他' },
  { value: 'undisclosed', label: '不愿透露', hint: '将按通用模型生成计划，精度略降' },
];

export const CONDITION_STATUS_OPTIONS: ReadonlyArray<{
  value: ConditionStatus;
  label: string;
}> = [
  { value: 'active', label: '持续中' },
  { value: 'history', label: '既往史' },
  { value: 'resolved', label: '已痊愈' },
];

export const INJURY_STATUS_OPTIONS: ReadonlyArray<{ value: InjuryStatus; label: string }> = [
  { value: 'active', label: '未愈' },
  { value: 'recovering', label: '康复中' },
  { value: 'resolved', label: '已痊愈' },
];

export const PREGNANCY_OPTIONS: ReadonlyArray<{ value: PregnancyStatus; label: string }> = [
  { value: 'not_applicable', label: '不适用' },
  { value: 'pregnant', label: '孕期' },
  { value: 'postpartum', label: '产后恢复期' },
  { value: 'breastfeeding', label: '哺乳期' },
];

/** PRD F-HEALTH-03 心血管症状（S3 多选，契约 v1.1） */
export const CARDIOVASCULAR_SYMPTOM_OPTIONS: ReadonlyArray<{
  value: CardiovascularSymptom;
  label: string;
}> = [
  { value: 'chest_pain', label: '胸痛' },
  { value: 'chest_tightness', label: '胸闷' },
  { value: 'palpitations', label: '心悸' },
  { value: 'syncope', label: '晕厥' },
  { value: 'exertional_dyspnea', label: '运动中呼吸困难' },
];

/** PRD F-GOAL-03 目标周期（周） */
export const GOAL_CYCLE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '4', label: '4 周' },
  { value: '8', label: '8 周' },
  { value: '12', label: '12 周' },
];

/** 慢病与手术史受控词表（code 与后端风险规则的受控词表对齐） */
export const CONDITION_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'hypertension', label: '高血压' },
  { value: 'coronary_heart_disease', label: '冠心病' },
  { value: 'arrhythmia', label: '心律失常' },
  { value: 'stroke', label: '脑卒中' },
  { value: 'diabetes_type2', label: '2 型糖尿病' },
  { value: 'prediabetes', label: '糖尿病前期' },
  { value: 'hyperlipidemia', label: '血脂异常' },
  { value: 'hyperuricemia', label: '高尿酸 / 痛风' },
  { value: 'fatty_liver', label: '脂肪肝' },
  { value: 'asthma', label: '哮喘' },
  { value: 'copd', label: '慢阻肺' },
  { value: 'sleep_apnea', label: '睡眠呼吸暂停' },
  { value: 'osteoarthritis', label: '关节疾病' },
  { value: 'osteoporosis', label: '骨质疏松' },
  { value: 'post_surgery', label: '近期手术 / 术后恢复期' },
  { value: 'other_condition', label: '其他慢病（补充说明）' },
];

/** 伤病部位受控词表（与接口的 area 字段对齐） */
export const INJURY_AREA_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'knee', label: '膝' },
  { value: 'lower_back', label: '腰' },
  { value: 'shoulder', label: '肩' },
  { value: 'ankle', label: '踝' },
  { value: 'wrist', label: '腕' },
  { value: 'other_area', label: '其他部位' },
];

/** 伤病类型：本期不细分，由后续安全规则引擎按部位判定 */
export const DEFAULT_INJURY_CODE = 'unspecified_injury';

export const SESSION_MINUTE_OPTIONS = [15, 30, 45, 60, 90] as const;

export const RISK_SEVERITY_LABELS: Record<RiskSeverity, string> = {
  high: '高危标记',
  caution: '需关注',
  info: '提示',
};

export const HEIGHT_RANGE = { min: 120, max: 230 } as const;
export const WEIGHT_RANGE = { min: 30, max: 250 } as const;
export const AGE_RANGE = { min: 12, max: 80 } as const;
export const MINOR_AGE = 18;

export const STEPS = [
  { key: 'basics', title: '基础信息', description: '性别、出生年份、身高、体重' },
  { key: 'health', title: '健康史与禁忌', description: '慢病、伤病、用药与孕产（可跳过细节）' },
  { key: 'goal', title: '目标与训练安排', description: '主目标、运动基础、频次与单次时长' },
] as const;

export type StepKey = (typeof STEPS)[number]['key'];
