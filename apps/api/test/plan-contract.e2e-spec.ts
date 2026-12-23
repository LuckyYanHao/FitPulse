import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import Ajv2020 from 'ajv/dist/2020';
import type { ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import request from 'supertest';
import { parse } from 'yaml';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PlanRepository } from '../src/modules/plan/plan.repository';
import { ProfileRepository } from '../src/modules/profile/profile.repository';
import { InMemoryPlanRepository } from './support/in-memory-plan.repository';
import { InMemoryProfileRepository } from './support/in-memory-profile.repository';

const USER_ID = '99999999-9999-4999-8999-999999999999';
const OPENAPI_PATH = path.resolve(
  __dirname,
  '../../../docs/tech/R-PLAN-001-plan-api.openapi.yaml',
);

function loadGeneratedPlanValidator(): {
  validate: ValidateFunction;
  document: Record<string, unknown>;
} {
  const document = parse(readFileSync(OPENAPI_PATH, 'utf8')) as Record<string, unknown>;
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  const schemaId = 'https://fitpulse.local/contracts/plan-openapi';
  ajv.addSchema({ ...document, $id: schemaId }, 'plan-openapi');
  const validate = ajv.getSchema(`${schemaId}#/components/schemas/GeneratedPlan`);
  if (!validate) {
    throw new Error('Plan OpenAPI 未声明 GeneratedPlan schema');
  }
  return { validate, document };
}

describe('训练计划契约校验 (e2e)', () => {
  let app: INestApplication;
  let profiles: InMemoryProfileRepository;
  let plans: InMemoryPlanRepository;

  beforeEach(async () => {
    profiles = new InMemoryProfileRepository();
    plans = new InMemoryPlanRepository();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ProfileRepository)
      .useValue(profiles)
      .overrideProvider(PlanRepository)
      .useValue(plans)
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('计划响应按 Plan OpenAPI 严格校验，generationMeta 风险快照字段被契约接受（SEC-78）', async () => {
    const { validate, document } = loadGeneratedPlanValidator();
    const meta = (
      document.components as {
        schemas: { GenerationMeta: { properties: Record<string, unknown> } };
      }
    ).schemas.GenerationMeta;
    expect(Object.keys(meta.properties)).toEqual(
      expect.arrayContaining(['riskSnapshotDigest', 'riskSnapshot', 'restrictionSnapshot']),
    );

    const created = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set('X-User-Id', USER_ID)
      .send({
        goal: 'fat_loss',
        goalCycleWeeks: 8,
        experienceLevel: 'beginner',
        schedule: { sessionsPerWeek: 3, sessionMinutes: 45 },
        body: { heightCm: 168, weightKg: 62.5 },
        demographics: { birthYear: 1994, sex: 'female' },
        consent: { dataProcessingVersion: 'v1' },
      });
    expect(created.status).toBe(201);

    const generated = await request(app.getHttpServer())
      .post('/api/v1/plans')
      .set('X-User-Id', USER_ID)
      .send({ profileVersion: created.body.version });
    expect(generated.status).toBe(201);
    expect(generated.body.generationMeta.riskSnapshotDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(generated.body.generationMeta.riskSnapshot).toBeDefined();
    expect(generated.body.generationMeta.restrictionSnapshot).toBeDefined();

    const valid = validate(generated.body) as boolean;
    expect(validate.errors ?? []).toEqual([]);
    expect(valid).toBe(true);
  });
});
