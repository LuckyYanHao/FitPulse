import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import {
  SAFETY_COPY_VERSION,
  SAFETY_TRIGGER_BASELINE_VERSION,
  SAFETY_TRIGGER_VERSION,
  SYMPTOM_CODES,
} from './track.types';
import type { SafetyLevel } from './track.types';

/**
 * 红旗触发清单（PRD v0.3 §9.7 / 安全评审 N-01）。
 *
 * 设计要点：
 * - 端侧内置冻结基线 `safety-trigger-baseline-v1`，服务端清单在此基础上**只加严**；
 * - 清单带规范化内容 SHA-256 + 服务端非对称签名（Ed25519 / ECDSA P-256）；
 * - `keyId` 与内置公钥固定列表匹配且在轮换窗口内才视为有效；
 * - 任一校验失败/规则缺口/清单超 64KB 都不得放行：端侧丢弃下发清单、回退内置基线，
 *   服务端判定器始终以基线常量执行，未知症状码按 L3；
 * - 未知症状码不在清单内也必须按 L3（见 safety-triage）。
 */

export const MANIFEST_MAX_BYTES = 64 * 1024;

export type SafetySignatureAlgorithm = 'Ed25519' | 'ECDSA_P-256';

export interface PainRule {
  min: number;
  max: number;
  level: SafetyLevel;
}

export interface AreaRule {
  area: string;
  population: 'cardiovascular' | 'general';
  minPain: number;
  maxPain: number | null;
  level: SafetyLevel;
}

export interface SymptomRule {
  code: string;
  level: SafetyLevel;
}

export interface CombinationRule {
  id: string;
  codes: string[];
  level: SafetyLevel;
}

export interface PopulationRule {
  id: string;
  riskCode: string;
  codes: string[];
  level: SafetyLevel;
}

export interface StructuralRule {
  id: string;
  level: SafetyLevel;
}

/** 红旗条目：含部位与人群限定，端侧离线求值必须完整持有（N-01） */
export interface RedFlagRule {
  code: string;
  level: SafetyLevel;
  areas: string[];
  populations: string[];
}

export interface ManifestCooldownPolicy {
  hardBlockHours: number;
  confirmUntilHours: number;
  allowActiveRecovery: boolean;
}

export interface SafetyTriggerManifest {
  version: string;
  baselineVersion: string;
  checksumAlgorithm: 'SHA-256';
  checksum: string;
  /** 签名算法；降级清单为 null（端侧必须丢弃并回退基线） */
  signatureAlgorithm: SafetySignatureAlgorithm | null;
  keyId: string | null;
  /** 格式 `base64:<base64>`，签名内容见 buildManifestSignaturePayload */
  signature: string | null;
  issuedAt: string | null;
  /** 服务端自检失败时的降级清单：端侧必须只用内置基线 */
  degraded: boolean;
  redFlags: RedFlagRule[];
  symptomCodes: string[];
  symptomRules: SymptomRule[];
  painRules: PainRule[];
  areaRules: AreaRule[];
  combinationRules: CombinationRule[];
  populationRules: PopulationRule[];
  structuralRules: StructuralRule[];
  copyRefs: Record<'L1' | 'L2' | 'L3', string>;
  cooldownPolicy: ManifestCooldownPolicy;
}

/** 急症级红旗（PRD §9.2.1，命中即 L3） */
export const RED_FLAG_SYMPTOMS: readonly string[] = [
  'chest_pain',
  'syncope',
  'severe_dyspnea',
  'stroke_signs',
  'severe_headache',
  'vision_change',
  'severe_bleeding',
  'anaphylaxis',
  'pregnancy_red_flag',
  'wound_red_flag',
];

/** 非急症症状（L2 起） */
export const CAUTION_SYMPTOMS: readonly string[] = ['palpitations', 'nausea', 'numbness', 'other'];

export const PAIN_RULES: readonly PainRule[] = [
  { min: 0, max: 0, level: 'none' },
  { min: 1, max: 3, level: 'L1' },
  { min: 4, max: 6, level: 'L2' },
  { min: 7, max: 10, level: 'L3' },
];

export const AREA_RULES: readonly AreaRule[] = [
  { area: 'chest', population: 'cardiovascular', minPain: 1, maxPain: null, level: 'L3' },
  { area: 'chest', population: 'general', minPain: 4, maxPain: null, level: 'L3' },
  { area: 'chest', population: 'general', minPain: 1, maxPain: 3, level: 'L2' },
];

export const COMBINATION_RULES: readonly CombinationRule[] = [
  { id: 'palpitations_with_chest_or_syncope', codes: ['palpitations', 'chest_pain'], level: 'L3' },
  { id: 'palpitations_with_syncope', codes: ['palpitations', 'syncope'], level: 'L3' },
  { id: 'nausea_with_chest_pain', codes: ['nausea', 'chest_pain'], level: 'L3' },
  { id: 'nausea_with_severe_headache', codes: ['nausea', 'severe_headache'], level: 'L3' },
];

export const POPULATION_RULES: readonly PopulationRule[] = [
  {
    id: 'pregnancy_red_flag',
    riskCode: 'RISK_PREGNANCY_OR_POSTPARTUM',
    codes: ['pregnancy_red_flag'],
    level: 'L3',
  },
  {
    id: 'post_surgery_wound',
    riskCode: 'RISK_POST_SURGERY',
    codes: ['wound_red_flag'],
    level: 'L3',
  },
  {
    id: 'cardiovascular_any_chest_pain',
    riskCode: 'RISK_CARDIOVASCULAR_HISTORY',
    codes: ['chest_pain'],
    level: 'L3',
  },
  {
    id: 'underage_any_cardiopulmonary',
    riskCode: 'RISK_UNDERAGE',
    codes: ['chest_pain', 'syncope', 'palpitations'],
    level: 'L3',
  },
];

/** 结构性判据（MVP 未采集端侧结构化信号，保留清单以满足三处同源） */
export const STRUCTURAL_RULES: readonly StructuralRule[] = [
  { id: 'cannot_complete_current_set', level: 'L3' },
  { id: 'joint_locking_or_buckling', level: 'L3' },
  { id: 'pain_not_relieved_after_rest', level: 'L3' },
  { id: 'pain_area_expanding', level: 'L3' },
];

/** 红旗条目的部位/人群限定（PRD v0.3 §9.7 TR-01 要求全量下发） */
export const RED_FLAG_RULES: readonly RedFlagRule[] = [
  { code: 'chest_pain', level: 'L3', areas: ['chest'], populations: ['all'] },
  { code: 'syncope', level: 'L3', areas: ['head'], populations: ['all'] },
  { code: 'severe_dyspnea', level: 'L3', areas: ['chest'], populations: ['all'] },
  { code: 'stroke_signs', level: 'L3', areas: ['head'], populations: ['all'] },
  { code: 'severe_headache', level: 'L3', areas: ['head'], populations: ['all'] },
  { code: 'vision_change', level: 'L3', areas: ['head'], populations: ['all'] },
  { code: 'severe_bleeding', level: 'L3', areas: ['other'], populations: ['all'] },
  { code: 'anaphylaxis', level: 'L3', areas: ['other'], populations: ['all'] },
  {
    code: 'pregnancy_red_flag',
    level: 'L3',
    areas: ['abdomen'],
    populations: ['pregnant', 'postpartum'],
  },
  { code: 'wound_red_flag', level: 'L3', areas: ['other'], populations: ['post_surgery'] },
];

const BASELINE_SYMPTOM_RULES: readonly SymptomRule[] = [
  ...RED_FLAG_SYMPTOMS.map((code) => ({ code, level: 'L3' as SafetyLevel })),
  ...CAUTION_SYMPTOMS.map((code) => ({ code, level: 'L2' as SafetyLevel })),
];

const COOLDOWN_POLICY: ManifestCooldownPolicy = {
  hardBlockHours: 24,
  confirmUntilHours: 72,
  allowActiveRecovery: true,
};

/** 内置基线：端侧冻结发布，服务端清单不得删除或降级 */
export function baselineSymptomCodes(): string[] {
  return [...SYMPTOM_CODES];
}

/**
 * 公钥固定与轮换（PRD v0.3 §9.7 TR-03/TR-11）。
 *
 * - 客户端同时信任 `current` 与 `previous` 两把公钥，重叠期 ≥90 天；
 * - `keyId` 不在固定列表、issuedAt 超出窗口或验签失败 → 回退内置基线。
 *
 * DEV ONLY：仓库内置的是开发/测试密钥对，生产必须通过
 * `SAFETY_MANIFEST_SIGNING_PRIVATE_KEY` / `SAFETY_MANIFEST_SIGNING_PUBLIC_KEY` /
 * `SAFETY_MANIFEST_SIGNING_KEY_ID` 注入（密钥由 KMS/Secret Manager 托管，不入库不入仓）。
 */
export interface PinnedSafetySigningKey {
  keyId: string;
  algorithm: SafetySignatureAlgorithm;
  publicKeyPem: string;
  privateKeyPem: string | null;
  validFrom: string;
  validUntil: string;
  status: 'current' | 'previous';
}

const DEV_CURRENT_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----
MC4CAQAwBQYDK2VwBCIEIILyZ/YL2CDSijMqlsHMziZRiC1oPwzI9/P6ZItxgsJ0
-----END PRIVATE KEY-----
`;

const DEV_CURRENT_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAQxeEDt62tz7GhY1wYGANMZypyPesHGNzZLbllRtKpBM=
-----END PUBLIC KEY-----
`;

const DEV_PREVIOUS_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA97iyobXli6WlC0xgQROc5gdeN22W3+apMPvkXNAk158=
-----END PUBLIC KEY-----
`;

const DEV_PREVIOUS_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----
MC4CAQAwBQYDK2VwBCIEID8oV4pwpKAjEjzZrzOvGoUFv2X3hPNGEx71n3h4vBe3
-----END PRIVATE KEY-----
`;

const BUILTIN_SIGNING_KEYS: readonly PinnedSafetySigningKey[] = [
  {
    keyId: 'safety-key-2026-01',
    algorithm: 'Ed25519',
    publicKeyPem: DEV_CURRENT_PUBLIC_KEY,
    privateKeyPem: DEV_CURRENT_PRIVATE_KEY,
    validFrom: '2026-01-01T00:00:00.000Z',
    // DEV ONLY：开发密钥长期有效；生产按 90 天重叠窗口轮换
    validUntil: '2099-12-31T23:59:59.000Z',
    status: 'current',
  },
  {
    keyId: 'safety-key-2025-10',
    algorithm: 'Ed25519',
    publicKeyPem: DEV_PREVIOUS_PUBLIC_KEY,
    privateKeyPem: DEV_PREVIOUS_PRIVATE_KEY,
    validFrom: '2025-10-01T00:00:00.000Z',
    // 与 current 重叠 2026-01-01 → 2026-04-01（90 天），之后仅验签不签发
    validUntil: '2026-04-01T00:00:00.000Z',
    status: 'previous',
  },
];

/** 运行期注入的签名密钥（生产使用；未注入时回退内置 DEV 密钥） */
function envSigningKey(): PinnedSafetySigningKey | null {
  const privateKeyPem = process.env.SAFETY_MANIFEST_SIGNING_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!privateKeyPem) {
    return null;
  }
  const keyId = process.env.SAFETY_MANIFEST_SIGNING_KEY_ID ?? 'safety-key-env';
  const algorithm = (process.env.SAFETY_MANIFEST_SIGNING_ALGORITHM ??
    'Ed25519') as SafetySignatureAlgorithm;
  let publicKeyPem = process.env.SAFETY_MANIFEST_SIGNING_PUBLIC_KEY?.replace(/\\n/g, '\n') ?? '';
  let privateKeyPemValue = privateKeyPem;
  try {
    privateKeyPemValue = createPrivateKey(privateKeyPem).export({
      type: 'pkcs8',
      format: 'pem',
    }) as string;
    if (!publicKeyPem) {
      publicKeyPem = createPublicKey(privateKeyPemValue).export({
        type: 'spki',
        format: 'pem',
      }) as string;
    }
  } catch {
    return null;
  }
  return {
    keyId,
    algorithm,
    publicKeyPem,
    privateKeyPem: privateKeyPemValue,
    validFrom: process.env.SAFETY_MANIFEST_SIGNING_VALID_FROM ?? '2026-01-01T00:00:00.000Z',
    validUntil: process.env.SAFETY_MANIFEST_SIGNING_VALID_UNTIL ?? '2099-12-31T23:59:59.000Z',
    status: 'current',
  };
}

/** 端侧固定公钥列表（仅公钥，供下发/校验使用） */
export function pinnedSafetyPublicKeys(): Array<
  Pick<PinnedSafetySigningKey, 'keyId' | 'algorithm' | 'publicKeyPem' | 'validFrom' | 'validUntil'>
> {
  return [envSigningKey(), ...BUILTIN_SIGNING_KEYS]
    .filter((key): key is PinnedSafetySigningKey => key !== null)
    .map(({ keyId, algorithm, publicKeyPem, validFrom, validUntil }) => ({
      keyId,
      algorithm,
      publicKeyPem,
      validFrom,
      validUntil,
    }));
}

function findPinnedKey(keyId: string): PinnedSafetySigningKey | null {
  const envKey = envSigningKey();
  if (envKey && envKey.keyId === keyId) {
    return envKey;
  }
  return BUILTIN_SIGNING_KEYS.find((key) => key.keyId === keyId) ?? null;
}

function activeSigningKey(): PinnedSafetySigningKey {
  const envKey = envSigningKey();
  if (envKey) {
    return envKey;
  }
  const current = BUILTIN_SIGNING_KEYS.find((key) => key.status === 'current');
  if (!current || !current.privateKeyPem) {
    throw new Error('安全触发清单签名密钥未配置');
  }
  return current;
}

function signPayload(payload: Buffer, key: PinnedSafetySigningKey, privateKeyPem: string): Buffer {
  if (key.algorithm === 'Ed25519') {
    return sign(null, payload, createPrivateKey(privateKeyPem));
  }
  return sign('sha256', payload, createPrivateKey(privateKeyPem));
}

/** 规范化 JSON（键排序、无空白、UTF-8） */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`)
    .join(',')}}`;
}

/** 参与 checksum/签名的清单主体（不含签名元数据，避免自引用） */
export function manifestSigningBody(manifest: SafetyTriggerManifest): Record<string, unknown> {
  return {
    version: manifest.version,
    baselineVersion: manifest.baselineVersion,
    redFlags: manifest.redFlags,
    symptomCodes: manifest.symptomCodes,
    symptomRules: manifest.symptomRules,
    painRules: manifest.painRules,
    areaRules: manifest.areaRules,
    combinationRules: manifest.combinationRules,
    populationRules: manifest.populationRules,
    structuralRules: manifest.structuralRules,
    copyRefs: manifest.copyRefs,
    cooldownPolicy: manifest.cooldownPolicy,
  };
}

/** 签名内容是 `version + "\n" + checksum + "\n" + canonical(body)`（PRD TR-03） */
export function buildManifestSignaturePayload(manifest: SafetyTriggerManifest): Buffer {
  return Buffer.from(
    `${manifest.version}\n${manifest.checksum}\n${canonicalize(manifestSigningBody(manifest))}`,
    'utf8',
  );
}

/** 规范化内容 SHA-256（不含 checksum 与签名元数据） */
export function computeManifestChecksum(manifest: SafetyTriggerManifest): string {
  const content = manifestSigningBody(manifest);
  return `sha256:${createHash('sha256').update(canonicalize(content)).digest('hex')}`;
}

function buildBody(): Omit<
  SafetyTriggerManifest,
  | 'checksumAlgorithm'
  | 'checksum'
  | 'signatureAlgorithm'
  | 'keyId'
  | 'signature'
  | 'issuedAt'
  | 'degraded'
> {
  return {
    version: SAFETY_TRIGGER_VERSION,
    baselineVersion: SAFETY_TRIGGER_BASELINE_VERSION,
    redFlags: RED_FLAG_RULES.map((rule) => ({
      ...rule,
      areas: [...rule.areas],
      populations: [...rule.populations],
    })),
    symptomCodes: baselineSymptomCodes(),
    symptomRules: BASELINE_SYMPTOM_RULES.map((rule) => ({ ...rule })),
    painRules: PAIN_RULES.map((rule) => ({ ...rule })),
    areaRules: AREA_RULES.map((rule) => ({ ...rule })),
    combinationRules: COMBINATION_RULES.map((rule) => ({ ...rule, codes: [...rule.codes] })),
    populationRules: POPULATION_RULES.map((rule) => ({ ...rule, codes: [...rule.codes] })),
    structuralRules: STRUCTURAL_RULES.map((rule) => ({ ...rule })),
    copyRefs: {
      L1: SAFETY_COPY_VERSION,
      L2: SAFETY_COPY_VERSION,
      L3: SAFETY_COPY_VERSION,
    },
    cooldownPolicy: { ...COOLDOWN_POLICY },
  };
}

/** 用指定密钥签名（用于轮换/测试；默认取当前签发密钥） */
export function signManifest(
  manifest: SafetyTriggerManifest,
  keyId?: string,
): SafetyTriggerManifest {
  const key = keyId ? findPinnedKey(keyId) : activeSigningKey();
  if (!key || !key.privateKeyPem) {
    throw new Error(`安全触发清单签名密钥不可用 keyId=${keyId ?? 'current'}`);
  }
  const signature = signPayload(buildManifestSignaturePayload(manifest), key, key.privateKeyPem);
  return {
    ...manifest,
    signatureAlgorithm: key.algorithm,
    keyId: key.keyId,
    signature: `base64:${signature.toString('base64')}`,
    issuedAt: new Date().toISOString(),
    degraded: false,
  };
}

/** 构建并签名服务端清单；签名异常时返回降级清单（fail-safe） */
export function buildSafetyTriggerManifest(now: Date = new Date()): SafetyTriggerManifest {
  const body = buildBody();
  const unsigned: SafetyTriggerManifest = {
    ...body,
    checksumAlgorithm: 'SHA-256',
    checksum: '',
    signatureAlgorithm: null,
    keyId: null,
    signature: null,
    issuedAt: now.toISOString(),
    degraded: true,
  };
  unsigned.checksum = computeManifestChecksum(unsigned);
  try {
    return signManifest(unsigned);
  } catch {
    // 签名不可用：不阻止判定器按基线执行，返回降级清单让端侧丢弃并回退内置基线
    return unsigned;
  }
}

export type ManifestSignatureErrorType =
  | 'SIGNATURE_MISSING'
  | 'SIGNATURE_ALGORITHM_UNSUPPORTED'
  | 'KEY_UNKNOWN'
  | 'KEY_ALGORITHM_MISMATCH'
  | 'KEY_NOT_YET_VALID'
  | 'KEY_EXPIRED'
  | 'ISSUED_AT_INVALID'
  | 'SIGNATURE_INVALID'
  | 'MANIFEST_TOO_LARGE';

export interface ManifestSignatureResult {
  valid: boolean;
  errorType: ManifestSignatureErrorType | null;
}

/** 端侧/服务端共用验签：keyId 固定 + 轮换窗口 + 签名内容 */
export function verifyManifestSignature(
  manifest: SafetyTriggerManifest,
  now: number = Date.now(),
): ManifestSignatureResult {
  const fail = (errorType: ManifestSignatureErrorType): ManifestSignatureResult => ({
    valid: false,
    errorType,
  });
  if (
    !manifest.signature ||
    !manifest.signatureAlgorithm ||
    !manifest.keyId ||
    !manifest.issuedAt
  ) {
    return fail('SIGNATURE_MISSING');
  }
  if (!['Ed25519', 'ECDSA_P-256'].includes(manifest.signatureAlgorithm)) {
    return fail('SIGNATURE_ALGORITHM_UNSUPPORTED');
  }
  const key = findPinnedKey(manifest.keyId);
  if (!key) {
    return fail('KEY_UNKNOWN');
  }
  if (key.algorithm !== manifest.signatureAlgorithm) {
    return fail('KEY_ALGORITHM_MISMATCH');
  }
  const issuedAt = Date.parse(manifest.issuedAt);
  if (Number.isNaN(issuedAt)) {
    return fail('ISSUED_AT_INVALID');
  }
  const validFrom = Date.parse(key.validFrom);
  const validUntil = Date.parse(key.validUntil);
  const clockSkewMs = 5 * 60 * 1000;
  if (Number.isFinite(validFrom) && issuedAt + clockSkewMs < validFrom) {
    return fail('KEY_NOT_YET_VALID');
  }
  if (Number.isFinite(validUntil) && issuedAt - clockSkewMs > validUntil) {
    return fail('KEY_EXPIRED');
  }
  if (now - issuedAt > 365 * 24 * 60 * 60 * 1000) {
    // 清单超过一年未更新视为过期（可热更新，PRD TR-10）
    return fail('KEY_EXPIRED');
  }
  const raw = manifest.signature.startsWith('base64:')
    ? manifest.signature.slice('base64:'.length)
    : manifest.signature;
  let signatureBytes: Buffer;
  try {
    signatureBytes = Buffer.from(raw, 'base64');
  } catch {
    return fail('SIGNATURE_INVALID');
  }
  try {
    const publicKey = createPublicKey(key.publicKeyPem);
    const payload = buildManifestSignaturePayload(manifest);
    const valid =
      key.algorithm === 'Ed25519'
        ? verify(null, payload, publicKey, signatureBytes)
        : verify('sha256', payload, publicKey, signatureBytes);
    return valid ? { valid: true, errorType: null } : fail('SIGNATURE_INVALID');
  } catch {
    return fail('SIGNATURE_INVALID');
  }
}

export interface ManifestValidationResult {
  valid: boolean;
  reasons: string[];
}

function ruleLevelAt(manifest: SafetyTriggerManifest, code: string): SafetyLevel | null {
  return (manifest.symptomRules ?? []).find((rule) => rule.code === code)?.level ?? null;
}

/**
 * 校验清单完整性与“只加严”约束（PRD v0.3 §9.7 TR-04～TR-07）。
 * 任一失败都必须拒绝信任该清单：端侧回退内置基线，服务端判定器按基线执行；
 * 内部 checksum 不一致属于服务端内容损坏，调用方需 fail-closed。
 */
export function validateSafetyTriggerManifest(
  manifest: SafetyTriggerManifest,
): ManifestValidationResult {
  const reasons: string[] = [];
  if (manifest.version !== SAFETY_TRIGGER_VERSION) {
    reasons.push('VERSION_MISMATCH');
  }
  if (manifest.baselineVersion !== SAFETY_TRIGGER_BASELINE_VERSION) {
    reasons.push('BASELINE_VERSION_MISMATCH');
  }
  if (!manifest.checksum || computeManifestChecksum(manifest) !== manifest.checksum) {
    reasons.push('CHECKSUM_INVALID');
  }
  if (manifest.checksumAlgorithm !== 'SHA-256') {
    reasons.push('CHECKSUM_ALGORITHM_UNSUPPORTED');
  }
  if (Buffer.byteLength(canonicalize(manifest), 'utf8') > MANIFEST_MAX_BYTES) {
    reasons.push('MANIFEST_TOO_LARGE');
  }

  const signature = verifyManifestSignature(manifest);
  if (!signature.valid && signature.errorType) {
    reasons.push(signature.errorType);
  }

  const codes = new Set(manifest.symptomCodes ?? []);
  for (const code of SYMPTOM_CODES) {
    if (!codes.has(code)) {
      reasons.push(`BASELINE_SYMPTOM_MISSING:${code}`);
    }
  }

  for (const baseline of BASELINE_SYMPTOM_RULES) {
    const level = ruleLevelAt(manifest, baseline.code);
    if (!level) {
      reasons.push(`SYMPTOM_RULE_MISSING:${baseline.code}`);
      continue;
    }
    if (levelRank(level) < levelRank(baseline.level)) {
      reasons.push(`SYMPTOM_RULE_WEAKENED:${baseline.code}`);
    }
  }

  // 红旗全量且不得降级
  for (const code of RED_FLAG_SYMPTOMS) {
    const red = (manifest.redFlags ?? []).find((rule) => rule.code === code);
    if (!red) {
      reasons.push(`RED_FLAG_MISSING:${code}`);
      continue;
    }
    if (levelRank(red.level) < 3) {
      reasons.push(`RED_FLAG_WEAKENED:${code}`);
    }
  }

  // 疼痛 0–10 必须被 painRules 完整覆盖（缺口按 L3，但不能静默通过）
  for (let score = 0; score <= 10; score += 1) {
    if (!(manifest.painRules ?? []).some((rule) => score >= rule.min && score <= rule.max)) {
      reasons.push(`PAIN_COVERAGE_GAP:${score}`);
    }
  }
  for (const baseline of PAIN_RULES) {
    if (baseline.level === 'none') {
      continue;
    }
    const rule = (manifest.painRules ?? []).find(
      (item) => item.min <= baseline.min && item.max >= baseline.max,
    );
    if (!rule || levelRank(rule.level) < levelRank(baseline.level)) {
      reasons.push(`PAIN_RULE_WEAKENED:${baseline.min}-${baseline.max}`);
    }
  }

  // 部位规则只加严：基线每条都必须有同人群且不更宽的覆盖
  for (const baseline of AREA_RULES) {
    const covered = (manifest.areaRules ?? []).some(
      (rule) =>
        rule.area === baseline.area &&
        rule.population === baseline.population &&
        rule.minPain <= baseline.minPain &&
        (baseline.maxPain === null
          ? rule.maxPain === null
          : rule.maxPain !== null && rule.maxPain >= baseline.maxPain) &&
        levelRank(rule.level) >= levelRank(baseline.level),
    );
    if (!covered) {
      reasons.push(`AREA_RULE_WEAKENED:${baseline.area}:${baseline.population}`);
    }
  }

  for (const baseline of COMBINATION_RULES) {
    const rule = (manifest.combinationRules ?? []).find((item) => item.id === baseline.id);
    if (!rule) {
      reasons.push(`COMBINATION_RULE_MISSING:${baseline.id}`);
      continue;
    }
    const ruleCodes = new Set(rule.codes ?? []);
    if (
      baseline.codes.some((code) => !ruleCodes.has(code)) ||
      levelRank(rule.level) < levelRank(baseline.level)
    ) {
      reasons.push(`COMBINATION_RULE_WEAKENED:${baseline.id}`);
    }
  }

  for (const baseline of POPULATION_RULES) {
    const rule = (manifest.populationRules ?? []).find((item) => item.id === baseline.id);
    if (!rule) {
      reasons.push(`POPULATION_RULE_MISSING:${baseline.id}`);
      continue;
    }
    const ruleCodes = new Set(rule.codes ?? []);
    if (
      rule.riskCode !== baseline.riskCode ||
      baseline.codes.some((code) => !ruleCodes.has(code)) ||
      levelRank(rule.level) < levelRank(baseline.level)
    ) {
      reasons.push(`POPULATION_RULE_WEAKENED:${baseline.id}`);
    }
  }

  for (const baseline of STRUCTURAL_RULES) {
    const rule = (manifest.structuralRules ?? []).find((item) => item.id === baseline.id);
    if (!rule || levelRank(rule.level) < levelRank(baseline.level)) {
      reasons.push(`STRUCTURAL_RULE_WEAKENED:${baseline.id}`);
    }
  }

  for (const level of ['L1', 'L2', 'L3'] as const) {
    if (!manifest.copyRefs?.[level]) {
      reasons.push(`COPY_REF_MISSING:${level}`);
    }
  }

  if ((manifest.cooldownPolicy?.hardBlockHours ?? 0) < 24) {
    reasons.push('COOLDOWN_WEAKENED');
  }
  if ((manifest.cooldownPolicy?.confirmUntilHours ?? 0) < 72) {
    reasons.push('COOLDOWN_WEAKENED');
  }
  if (manifest.cooldownPolicy?.allowActiveRecovery !== true) {
    reasons.push('COOLDOWN_WEAKENED');
  }

  return { valid: reasons.length === 0, reasons };
}

/** checksum 不一致 = 服务端内容损坏/被篡改，调用方必须 fail-closed */
export function isManifestIntegrityFailure(result: ManifestValidationResult): boolean {
  return result.reasons.includes('CHECKSUM_INVALID');
}

export function isKnownSymptomCode(code: string): boolean {
  return (SYMPTOM_CODES as readonly string[]).includes(code);
}

/** 单症状码基线等级；未知码按 L3（PRD §9.4.3 第 1 条） */
export function symptomLevel(code: string): SafetyLevel {
  if (RED_FLAG_SYMPTOMS.includes(code)) {
    return 'L3';
  }
  if (CAUTION_SYMPTOMS.includes(code)) {
    return 'L2';
  }
  return 'L3';
}

export function levelRank(level: SafetyLevel): number {
  return level === 'L3' ? 3 : level === 'L2' ? 2 : level === 'L1' ? 1 : 0;
}

/** 合并端侧等级与服务端等级：只升不降（PRD §9.4.4） */
export function maxSafetyLevel(left: SafetyLevel, right: SafetyLevel): SafetyLevel {
  return levelRank(left) >= levelRank(right) ? left : right;
}
