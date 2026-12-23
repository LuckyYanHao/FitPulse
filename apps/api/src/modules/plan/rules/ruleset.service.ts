import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import type { ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { ApiError } from '../../../common/errors/api-error';
import type { AppConfig } from '../../../config/configuration';
import { RISK_RULESET_VERSION } from '../../profile/domain/profile.types';
import { SAFETY_TAGS } from './ruleset.types';
import type { Ruleset } from './ruleset.types';

/**
 * rules-v1 现行文件的 SHA-256 pin（OI-06：检查和在发布流程中固化）。
 * 规则文件任何改动都会导致启动失败，必须先升 rulesetVersion、同步规则用例并更新本 pin。
 */
export const PINNED_RULESET_SHA256 =
  '2606e808677cb6b3e77de699658c45403151e5e9efeb420dc4b9f7df859e0e35';

const RULESET_FILENAME = 'rules-v1.json';
const SCHEMA_FILENAME = 'rules-v1.schema.json';

export class RulesetLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RulesetLoadError';
  }
}

/**
 * 安全规则集加载器（rules-v1）。
 *
 * 启动期完成三件事，任一失败即拒绝提供服务（fail-closed，FC-29）：
 * 1) 读取 JSON 并计算文件 SHA-256，与 pin / 环境变量比对；
 * 2) 用 docs/security/rules-v1.schema.json 做 JSON Schema 校验；
 * 3) 关键语义自检（版本、枚举数量、规则覆盖），避免「结构合法但语义残缺」。
 */
@Injectable()
export class RulesetService {
  private readonly logger = new Logger(RulesetService.name);
  private ruleset: Ruleset | null = null;
  private checksum: string | null = null;
  private loadError: string | null = null;

  constructor(@Optional() private readonly config?: ConfigService<AppConfig, true>) {}

  onModuleInit(): void {
    try {
      this.load();
    } catch (error) {
      this.logger.error(
        `安全规则集加载失败，服务拒绝启动：${error instanceof Error ? error.message : '未知错误'}`,
      );
      throw error;
    }
  }

  /** 同步加载，启动期调用；测试可直接调用以校验失败分支 */
  load(): Ruleset {
    const rulesetPath = this.resolvePath(RULESET_FILENAME);
    const schemaPath = this.resolvePath(SCHEMA_FILENAME);
    const raw = readFileSync(rulesetPath);
    const checksum = createHash('sha256').update(raw).digest('hex');
    const expected = this.expectedChecksum();

    if (checksum !== expected) {
      throw this.fail(
        `规则集 checksum 不匹配（期望 ${expected.slice(0, 12)}…，实际 ${checksum.slice(0, 12)}…）`,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      throw this.fail('规则集不是合法 JSON');
    }

    let schema: unknown;
    try {
      schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
    } catch {
      throw this.fail('规则集 schema 无法读取或不是合法 JSON');
    }

    const ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(ajv);
    let validate: ValidateFunction;
    try {
      validate = ajv.compile(schema as object);
    } catch {
      throw this.fail('规则集 schema 无法编译');
    }

    if (!validate(parsed)) {
      const details = (validate.errors ?? [])
        .slice(0, 5)
        .map((error) => `${error.instancePath || '/'} ${error.message ?? 'invalid'}`)
        .join('; ');
      throw this.fail(`规则集 schema 校验失败：${details}`);
    }

    const ruleset = parsed as Ruleset;
    assertSemanticIntegrity(ruleset);

    this.ruleset = ruleset;
    this.checksum = checksum;
    this.loadError = null;
    this.logger.log(
      `安全规则集已加载 version=${ruleset.rulesetVersion} status=${ruleset.status} checksum=${checksum.slice(0, 12)}…`,
    );
    return ruleset;
  }

  isReady(): boolean {
    return this.ruleset !== null;
  }

  /** 运行时消费入口：未就绪一律 503，禁止返回未校验计划（FC-29/FC-30） */
  assertReady(): Ruleset {
    if (!this.ruleset) {
      throw new ApiError('PLAN_GENERATION_UNAVAILABLE', '计划生成暂时不可用，请稍后重试', 503);
    }
    return this.ruleset;
  }

  getChecksum(): string | null {
    return this.checksum;
  }

  getLoadError(): string | null {
    return this.loadError;
  }

  private fail(message: string): RulesetLoadError {
    this.ruleset = null;
    this.checksum = null;
    this.loadError = message;
    return new RulesetLoadError(message);
  }

  private expectedChecksum(): string {
    return this.config?.get('rulesetExpectedSha256', { infer: true }) ?? PINNED_RULESET_SHA256;
  }

  private resolvePath(filename: string): string {
    const configured = this.config?.get('rulesetPath', { infer: true }) ?? null;
    const candidates = configured
      ? filename === RULESET_FILENAME
        ? [path.resolve(configured)]
        : [path.join(path.dirname(path.resolve(configured)), filename)]
      : [
          path.resolve(process.cwd(), 'docs/security', filename),
          path.resolve(process.cwd(), '../../docs/security', filename),
          // 源码与 dist 同构：rules -> plan -> modules -> src|dist -> api -> apps -> repo
          path.resolve(__dirname, '../../../../../../docs/security', filename),
        ];

    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return candidate;
      }
    }
    throw this.fail(`找不到安全规则集文件 ${filename}`);
  }
}

/** 结构之外的语义自检：规则集残缺同样不得上线 */
function assertSemanticIntegrity(ruleset: Ruleset): void {
  const problems: string[] = [];

  if (ruleset.rulesetVersion !== 'rules-v1') {
    problems.push(`rulesetVersion 必须为 rules-v1，实际 ${ruleset.rulesetVersion}`);
  }
  if (ruleset.enums.forbiddenTag.length !== SAFETY_TAGS.length) {
    problems.push(`forbiddenTag 数量应为 ${SAFETY_TAGS.length}`);
  }
  for (const tag of SAFETY_TAGS) {
    if (!ruleset.enums.forbiddenTag.includes(tag)) {
      problems.push(`缺少安全标签 ${tag}`);
    }
  }
  if (ruleset.riskCodeRules.length !== ruleset.enums.riskCode.length) {
    problems.push('riskCodeRules 未覆盖全部风险码');
  }
  const ruleCodes = new Set(ruleset.riskCodeRules.map((rule) => rule.code));
  for (const code of ruleset.enums.riskCode) {
    if (!ruleCodes.has(code)) {
      problems.push(`风险码 ${code} 缺少约束规则`);
    }
  }
  if (ruleset.experienceRules.length !== 4) {
    problems.push('experienceRules 必须覆盖 4 个经验等级');
  }
  if (ruleset.goalRules.length !== 5) {
    problems.push('goalRules 必须覆盖 5 个训练目标');
  }
  if (!ruleset.textValidation.requiredDisclaimer.includes('不构成医疗诊断')) {
    problems.push('免责声明缺少非医疗诊断表述');
  }
  if (ruleset.failClosed.length < 30) {
    problems.push('failClosed 规则少于 30 条，疑似规则集残缺');
  }
  if (ruleset.cycleValidation.length < 10) {
    problems.push('cycleValidation 规则少于 10 条');
  }
  if (!ruleset.actionLibrary.requiredExerciseFields.includes('safetyTags')) {
    problems.push('动作库缺少 safetyTags 必填约束');
  }
  // H-14/H-15：重算策略必须与实现版本一致、禁止多版本白名单、写回必须 CAS
  if (!ruleset.recomputePolicy?.enabled) {
    problems.push('缺少启用的 recomputePolicy');
  } else {
    const policy = ruleset.recomputePolicy;
    if (
      policy.currentRiskRulesetVersion !== RISK_RULESET_VERSION ||
      policy.acceptedRiskRulesetVersions.length !== 1 ||
      policy.acceptedRiskRulesetVersions[0] !== RISK_RULESET_VERSION
    ) {
      problems.push(
        `recomputePolicy 只能接受当前实现版本 ${RISK_RULESET_VERSION}（禁止多版本白名单）`,
      );
    }
    if (!policy.multiVersionWhitelistForbidden) {
      problems.push('recomputePolicy.multiVersionWhitelistForbidden 必须为 true');
    }
    for (const field of ['version', 'riskEvaluatedAt', 'riskDigest']) {
      if (!policy.writeBack.casFields.includes(field)) {
        problems.push(`recomputePolicy.writeBack.casFields 缺少 ${field}`);
      }
    }
    if (policy.writeBack.appendAuditSource !== 'auto_reevaluation') {
      problems.push('recomputePolicy.writeBack.appendAuditSource 必须为 auto_reevaluation');
    }
    if (policy.ttlHours !== ruleset.riskFlagIntegrity.ttlHours) {
      problems.push('recomputePolicy.ttlHours 必须与 riskFlagIntegrity.ttlHours 一致');
    }
  }

  if (problems.length > 0) {
    throw new RulesetLoadError(`规则集语义校验失败：${problems.join('；')}`);
  }
}
