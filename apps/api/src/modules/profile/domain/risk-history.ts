import type {
  RiskCode,
  RiskEventTriggerSource,
  RiskFlag,
  RiskHistoryEvent,
  RiskHistorySource,
  RiskSeverityLevel,
} from './profile.types';

/**
 * 风险历史回溯窗口（R-TRACK-004 P0-02）。
 *
 * 画像编辑只能「加严」不能「自证解除医疗许可」：门禁同时读取当前风险标记与近 90 天
 * 追加式历史的最严等级。窗口长度沿用 PRD 的 90 天保守值，
 * TODO(R-TRACK-004)：90 天窗口需安全工程师确认后定稿。
 */
export const RISK_HISTORY_WINDOW_DAYS = 90;
export const RISK_HISTORY_WINDOW_MS = RISK_HISTORY_WINDOW_DAYS * 24 * 60 * 60 * 1000;

const SEVERITY_RANK: Record<RiskSeverityLevel, number> = {
  none: 0,
  info: 1,
  caution: 2,
  high: 3,
};

export interface RiskSummary {
  maxSeverity: RiskSeverityLevel;
  requiresMedicalClearance: boolean;
  riskCodes: RiskCode[];
}

export function summarizeRiskFlags(flags: RiskFlag[]): RiskSummary {
  let maxSeverity: RiskSeverityLevel = 'none';
  let requiresMedicalClearance = false;

  for (const flag of flags) {
    if (SEVERITY_RANK[flag.severity] > SEVERITY_RANK[maxSeverity]) {
      maxSeverity = flag.severity;
    }
    if (flag.requiresMedicalClearance) {
      requiresMedicalClearance = true;
    }
  }

  return {
    maxSeverity,
    requiresMedicalClearance,
    riskCodes: [...new Set(flags.map((flag) => flag.code))].sort() as RiskCode[],
  };
}

export interface RiskEventAudit {
  triggerReason: string | null;
  triggerSource: RiskEventTriggerSource;
  previousRiskCodes: RiskCode[];
  previousMaxSeverity: RiskSeverityLevel;
  previousRiskDigest: string | null;
  actor: string | null;
  requestId: string | null;
}

export function buildRiskHistoryEvent(input: {
  id: string;
  flags: RiskFlag[];
  riskRulesetVersion: string;
  riskEvaluatedAt: string;
  riskDigest: string | null;
  source: RiskHistorySource;
  audit?: Partial<RiskEventAudit>;
  createdAt?: string;
}): RiskHistoryEvent {
  const summary = summarizeRiskFlags(input.flags);
  return {
    id: input.id,
    riskRulesetVersion: input.riskRulesetVersion,
    riskEvaluatedAt: input.riskEvaluatedAt,
    riskDigest: input.riskDigest,
    maxSeverity: summary.maxSeverity,
    requiresMedicalClearance: summary.requiresMedicalClearance,
    riskCodes: summary.riskCodes,
    source: input.source,
    triggerReason: input.audit?.triggerReason ?? null,
    triggerSource: input.audit?.triggerSource ?? 'profile_update',
    previousRiskCodes: input.audit?.previousRiskCodes ?? [],
    previousMaxSeverity: input.audit?.previousMaxSeverity ?? 'none',
    previousRiskDigest: input.audit?.previousRiskDigest ?? null,
    actor: input.audit?.actor ?? null,
    requestId: input.audit?.requestId ?? null,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}

/** 仅保留窗口内事件；时间非法的事件按过期处理（不参与门禁） */
export function recentRiskHistory(
  events: RiskHistoryEvent[] | null | undefined,
  now: number = Date.now(),
): RiskHistoryEvent[] {
  if (!events || events.length === 0) {
    return [];
  }
  return events.filter((event) => {
    const recordedAt = Date.parse(event.createdAt);
    return Number.isFinite(recordedAt) && now - recordedAt <= RISK_HISTORY_WINDOW_MS;
  });
}

export interface HistoricalRiskSummary extends RiskSummary {
  eventCount: number;
}

/** 历史最严等级：多事件取 severity 最大，风险码取并集 */
export function summarizeRiskHistory(
  events: RiskHistoryEvent[] | null | undefined,
  now: number = Date.now(),
): HistoricalRiskSummary {
  const recent = recentRiskHistory(events, now);
  let maxSeverity: RiskSeverityLevel = 'none';
  let requiresMedicalClearance = false;
  const codes = new Set<RiskCode>();

  for (const event of recent) {
    if (SEVERITY_RANK[event.maxSeverity] > SEVERITY_RANK[maxSeverity]) {
      maxSeverity = event.maxSeverity;
    }
    if (event.requiresMedicalClearance) {
      requiresMedicalClearance = true;
    }
    for (const code of event.riskCodes) {
      codes.add(code);
    }
  }

  return {
    maxSeverity,
    requiresMedicalClearance,
    riskCodes: [...codes].sort(),
    eventCount: recent.length,
  };
}

/** 当前风险码 + 窗口内历史风险码（去重），供规则重放 */
export function collectRiskCodes(
  flags: RiskFlag[],
  history: RiskHistoryEvent[] | null | undefined,
  now: number = Date.now(),
): RiskCode[] {
  const codes = new Set<RiskCode>(flags.map((flag) => flag.code));
  for (const event of recentRiskHistory(history, now)) {
    for (const code of event.riskCodes) {
      codes.add(code);
    }
  }
  return [...codes].sort();
}
