import type {
  PainArea,
  SafetyLevel,
  SessionStatus,
  SkipReason,
  SymptomCode,
} from '../api/track';

/** 训练执行页面文案与枚举展示；安全文案版本 safety-copy-v1（PRD §9.6） */

export const SESSION_STATUS_LABELS: Record<SessionStatus, string> = {
  in_progress: '进行中',
  completed: '已完成',
  aborted: '因不适终止',
  skipped: '已跳过',
  auto_closed: '自动结束',
};

export const SESSION_TYPE_LABELS: Record<'training' | 'active_recovery', string> = {
  training: '训练日',
  active_recovery: '主动恢复',
};

export const PAIN_AREA_LABELS: Record<PainArea, string> = {
  chest: '胸部',
  head: '头部',
  neck: '颈部',
  shoulder: '肩部',
  lower_back: '腰部',
  elbow: '肘部',
  wrist: '腕部',
  hip: '髋部',
  knee: '膝部',
  ankle: '踝部',
  abdomen: '腹部',
  other: '其他部位',
};

export const SYMPTOM_LABELS: Record<SymptomCode, string> = {
  chest_pain: '胸痛、胸闷或胸部压迫感',
  syncope: '头晕眼黑、站立不稳或晕厥',
  severe_dyspnea: '明显呼吸困难、喘不上气',
  palpitations: '心跳异常快、乱或漏跳',
  stroke_signs: '口角歪斜、说话不清、一侧肢体无力',
  severe_headache: '突发剧烈头痛',
  vision_change: '视物模糊、视野缺损',
  severe_bleeding: '明显出血且止不住',
  anaphylaxis: '全身皮疹、面唇肿胀',
  nausea: '恶心或反复呕吐',
  numbness: '肢体麻木',
  pregnancy_red_flag: '腹痛、出血、宫缩或胎动异常',
  wound_red_flag: '伤口疼痛加重、裂开或渗液',
  other: '其他不适',
};

export const SKIP_REASON_LABELS: Record<SkipReason, string> = {
  too_hard: '难度过大',
  equipment_unavailable: '器械不可用',
  pain: '疼痛或不适',
  no_time: '时间不足',
  other: '其他原因',
};

/** 整体 RPE 文字解释（PRD FB-01：不能只给数字） */
export const RPE_LABELS: Record<number, string> = {
  1: '非常轻松，几乎不费力',
  2: '轻松，还能长时间继续',
  3: '较轻，呼吸平稳',
  4: '有点用力，仍可正常交谈',
  5: '中等偏轻，需要专注',
  6: '有些吃力，还能再做约 4 次',
  7: '吃力，还能再做约 3 次',
  8: '很吃力，还能再做约 2 次',
  9: '非常吃力，还能再做约 1 次',
  10: '力竭，无法继续',
};

export const SAFETY_LEVEL_LABELS: Record<SafetyLevel, string> = {
  none: '无安全事件',
  L1: 'L1 · 提示调整',
  L2: 'L2 · 建议停止',
  L3: 'L3 · 强制终止',
};

/** L3 终止页文案（PRD §9.6.1；端侧内置同名文案，不等待网络） */
export const L3_COPY: Record<string, string> = {
  SAFETY_STOP_CHEST_PAIN:
    '已为你停止本次训练。你上报了胸痛或胸闷。请立即停止活动并坐下休息；如症状持续、加重或伴出汗、恶心，请立即拨打 120 或前往急诊。请勿自行驾车前往，尽量让他人陪同。本提示不构成医疗诊断。',
  SAFETY_STOP_SYNCOPE:
    '已为你停止本次训练。你上报了头晕眼黑或晕厥。请立即坐下或平躺，避免跌倒；如再次发生、持续不缓解或伴胸痛、心悸，请立即拨打 120 或前往急诊。请勿独自离开，尽量让他人陪同。本提示不构成医疗诊断。',
  SAFETY_STOP_DYSPNEA:
    '已为你停止本次训练。你上报了明显呼吸困难。请立即停止活动并保持坐位休息；如休息后仍说话费力、口唇发紫或症状加重，请立即拨打 120 或前往急诊。本提示不构成医疗诊断。',
  SAFETY_STOP_STROKE_SIGNS:
    '已为你停止本次训练。你上报了口角歪斜、说话不清或一侧肢体无力。请立即拨打 120，并记录症状开始时间；不要自行驾车，等待急救人员到场。本提示不构成医疗诊断。',
  SAFETY_STOP_SEVERE_HEADACHE:
    '已为你停止本次训练。你上报了突发剧烈头痛。请立即停止活动并休息；如伴呕吐、视物异常、说话不清或肢体无力，请立即拨打 120 或前往急诊。本提示不构成医疗诊断。',
  SAFETY_STOP_BLEEDING:
    '已为你停止本次训练。你上报了明显出血。请立即加压止血并保持安静；如出血不止、量大或伴头晕，请立即拨打 120 或前往急诊。本提示不构成医疗诊断。',
  SAFETY_STOP_ANAPHYLAXIS:
    '已为你停止本次训练。你上报了皮疹、面唇肿胀或呼吸困难。请立即拨打 120；如你已被医生配备应急药物，请按医嘱使用。本提示不构成医疗诊断。',
  SAFETY_STOP_PREGNANCY:
    '已为你停止本次训练。你上报了腹痛、出血、宫缩或胎动异常。请立即停止活动并休息；请尽快联系你的产科医生或前往急诊，不要等待症状自行缓解。本提示不构成医疗诊断。',
  SAFETY_STOP_WOUND:
    '已为你停止本次训练。你上报了伤口疼痛加重、裂开或渗液。请停止活动并保护伤口；请尽快联系你的手术医生或前往就诊。本提示不构成医疗诊断。',
  SAFETY_STOP_HIGH_PAIN:
    '已为你停止本次训练。你上报的疼痛程度较高。请停止活动并休息，避免继续使用该部位；如疼痛持续、加重或伴肿胀、不能承重，请尽快就医。本提示不构成医疗诊断。',
  SAFETY_STOP_UNKNOWN_SYMPTOM:
    '已为你停止本次训练。系统无法确认你上报的症状类型，已按最保守方式停止。请休息观察；如出现胸痛、呼吸困难、晕厥或症状持续，请立即就医。本提示不构成医疗诊断。',
};

/** L2 提示（PRD §9.6.2）；继续训练需二次确认 */
export const L2_COPY: Record<string, string> = {
  SAFETY_WARN_MODERATE_PAIN:
    '你上报了中度疼痛。建议停止当前动作并休息；如休息后仍疼痛，建议结束本次训练。继续训练可能加重不适。',
  SAFETY_WARN_PALPITATIONS:
    '你上报了心悸。建议停止当前动作并休息，观察是否缓解；如伴胸闷、头晕或持续不缓解，请结束训练并就医。',
  SAFETY_WARN_NAUSEA:
    '你上报了恶心。建议暂停并补充水分、休息；如伴胸痛、剧烈头痛或反复呕吐，请立即结束训练并就医。',
  SAFETY_WARN_NUMBNESS:
    '你上报了局部麻木。建议停止当前动作并调整姿势；如麻木范围扩大或持续不缓解，请结束训练并就医。',
};

/** L1 提示（PRD §9.6.2） */
export const L1_COPY: Record<string, string> = {
  SAFETY_ADVICE_MILD_PAIN:
    '你上报了轻度疼痛。建议降低负荷、缩小动作幅度并延长休息；如疼痛加重请立即停止。',
};

export const TRACK_DISCLAIMER =
  '本训练记录仅用于健身参考，不构成医疗诊断、治疗建议或用药指导。如有不适，请立即停止并咨询专业医生。';

export function safetyCopy(code: string | null | undefined, fallback: string): string {
  if (!code) {
    return fallback;
  }
  return L3_COPY[code] ?? L2_COPY[code] ?? L1_COPY[code] ?? fallback;
}
