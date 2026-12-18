import type {
  Equipment,
  ExercisePattern,
  ExplanationSource,
  PlanGenerator,
  PlanPhase,
  RestrictionLevel,
  SessionType,
} from '../api/plan';
import { GOAL_OPTIONS } from '../profile/constants';

/**
 * 训练计划页面文案与枚举展示。
 *
 * 约定：
 * - 枚举值以 R-PLAN-001 OpenAPI 为准，这里只提供中文展示；
 * - 强度、限制、替代动作等安全信息全部直接展示服务端字段，端侧不复算规则；
 * - RPE 文字解释与免责声明遵循 PRD 8.5 / 11.3 的口径，法务定稿后统一替换。
 */

export const GOAL_LABELS: Record<string, string> = Object.fromEntries(
  GOAL_OPTIONS.map((option) => [option.value, option.label]),
);

export const PHASE_LABELS: Record<PlanPhase, string> = {
  adaptation: '适应周',
  accumulation: '累积周',
  deload: '减量周',
};

export const SESSION_TYPE_LABELS: Record<SessionType, string> = {
  training: '训练日',
  active_recovery: '主动恢复',
};

export const GENERATOR_LABELS: Record<PlanGenerator, string> = {
  llm: 'AI 个性化',
  rule_baseline: '标准安全模板',
};

export const RESTRICTION_LEVEL_LABELS: Record<RestrictionLevel, string> = {
  none: '无额外限制',
  caution: '已限制强度',
  medical_clearance_required: '需医生许可',
};

export const EXPLANATION_SOURCE_LABELS: Record<ExplanationSource, string> = {
  risk: '风险约束',
  profile: '画像与时间',
  progression: '周期进阶',
  fallback: '降级说明',
};

export const EQUIPMENT_LABELS: Record<Equipment, string> = {
  bodyweight: '徒手',
  band: '弹力带',
  dumbbell: '哑铃',
  machine: '器械',
  barbell: '杠铃',
  kettlebell: '壶铃',
  cardio_machine: '有氧器械',
};

export const PATTERN_LABELS: Record<ExercisePattern, string> = {
  squat: '蹲',
  hinge: '髋铰链',
  push: '推',
  pull: '拉',
  core: '核心',
  aerobic: '有氧',
  mobility: '活动度',
};

/** rules-v1 forbiddenTag 的 21 个安全标签，仅用于展示，端侧不做规则判定 */
export const SAFETY_TAG_LABELS: Record<string, string> = {
  hiit: '高强度间歇',
  sprint: '冲刺',
  max_load: '极限重量',
  percent_1rm: '1RM 百分比负荷',
  one_rm_test: '1RM 测试',
  valsalva: '憋气发力',
  supine: '仰卧体位',
  jump: '跳跃',
  impact_run: '跑步冲击',
  abdominal_pressure: '腹部受压',
  high_iap: '高腹压',
  loaded: '负重',
  wound_stretch: '牵拉伤口',
  overhead_press: '过头推举',
  deep_knee_flexion: '深屈膝',
  unstable_support: '不稳定支撑',
  wrist_extension_load: '腕伸负荷',
  long_duration_failure: '长时间力竭',
  heat_environment: '高温环境',
  cold_air_high_intensity: '冷空气高强度',
  fasted_high_intensity: '空腹高强度',
};

export const WEEKDAY_LABELS: Record<number, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
};

export const RPE_HINT =
  'RPE 为主观用力程度（1–10，10 代表力竭），请以体感为准；出现疼痛或不适请立即停止。';
