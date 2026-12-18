import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../../config/configuration';
import { RulesetService } from './ruleset.service';
import { SAFETY_TAGS } from './ruleset.types';

const DOCS_DIR = path.resolve(__dirname, '../../../../../../docs/security');

function configFor(rulesetPath: string | null, sha: string | null): ConfigService<AppConfig, true> {
  return {
    get: (key: string) => {
      if (key === 'rulesetPath') return rulesetPath;
      if (key === 'rulesetExpectedSha256') return sha;
      return undefined;
    },
  } as unknown as ConfigService<AppConfig, true>;
}

describe('RulesetService（rules-v1 加载与 fail-closed）', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'fitpulse-ruleset-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('加载真实 rules-v1：schema、checksum 与语义校验通过', () => {
    const service = new RulesetService();
    expect(service.isReady()).toBe(false);
    const ruleset = service.load();

    expect(ruleset.rulesetVersion).toBe('rules-v1');
    expect(service.isReady()).toBe(true);
    expect(service.getChecksum()).toMatch(/^[0-9a-f]{64}$/);
    expect(ruleset.enums.forbiddenTag).toHaveLength(21);
    expect(new Set(ruleset.enums.forbiddenTag)).toEqual(new Set(SAFETY_TAGS));
    expect(ruleset.riskCodeRules).toHaveLength(11);
    expect(ruleset.failClosed.length).toBeGreaterThanOrEqual(30);
    expect(ruleset.textValidation.requiredDisclaimer).toContain('不构成医疗诊断');
  });

  it('未就绪时 assertReady 抛 503 PLAN_GENERATION_UNAVAILABLE', () => {
    const service = new RulesetService();
    expect(() => service.assertReady()).toThrow(
      expect.objectContaining({ code: 'PLAN_GENERATION_UNAVAILABLE' }),
    );
  });

  it('checksum 不匹配时拒绝加载（FC-29）', () => {
    const original = readFileSync(path.join(DOCS_DIR, 'rules-v1.json'), 'utf8');
    writeFileSync(path.join(tempDir, 'rules-v1.json'), `${original}\n`);
    writeFileSync(
      path.join(tempDir, 'rules-v1.schema.json'),
      readFileSync(path.join(DOCS_DIR, 'rules-v1.schema.json')),
    );

    const service = new RulesetService(configFor(path.join(tempDir, 'rules-v1.json'), null));
    expect(() => service.load()).toThrow(/checksum 不匹配/);
    expect(service.isReady()).toBe(false);
    expect(() => service.assertReady()).toThrow(
      expect.objectContaining({ code: 'PLAN_GENERATION_UNAVAILABLE' }),
    );
  });

  it('schema 校验失败时拒绝加载', () => {
    const invalid = JSON.stringify({ rulesetVersion: 'rules-v1' });
    const file = path.join(tempDir, 'rules-v1.json');
    writeFileSync(file, invalid);
    writeFileSync(
      path.join(tempDir, 'rules-v1.schema.json'),
      readFileSync(path.join(DOCS_DIR, 'rules-v1.schema.json')),
    );
    const sha = createHash('sha256').update(readFileSync(file)).digest('hex');

    const service = new RulesetService(configFor(file, sha));
    expect(() => service.load()).toThrow(/schema 校验失败/);
  });

  it('规则集文件缺失时拒绝加载', () => {
    const service = new RulesetService(configFor(path.join(tempDir, 'missing'), null));
    expect(() => service.load()).toThrow(/找不到安全规则集文件/);
  });
});
