#!/usr/bin/env node
/**
 * 把历史 demo 数据（画像/计划/训练记录）绑定的 user_id 映射到可登录的测试账号（R-USER-001）。
 *
 * 背景：历史 demo 数据只有 `user_id`（UUID），没有 users 行，无法用真实账号登录后访问。
 * 本脚本为指定 UUID 创建 users 行（或复用已存在的同一账号），使这些历史数据归属到正确账号。
 *
 * 安全约束：
 * - NODE_ENV=production 直接拒绝执行；
 * - 全流程单事务，任一映射冲突则整体回滚，避免把历史数据挂到错误账号；
 * - 只打印 UUID 与邮箱，绝不打印明文密码或哈希；
 * - 默认按 A/B/C/D 四个演示 UUID 执行，可用 --user 覆盖；支持 --dry-run 预演。
 *
 * 用法：
 *   pnpm --filter @fitpulse/api db:bind-demo-users -- --password 'Demo!Passw0rd'
 *   pnpm --filter @fitpulse/api db:bind-demo-users -- \
 *     --user A=22222222-2222-4222-8222-222222222222:demo.a@fitpulse.local \
 *     --user B=33333333-3333-4333-8333-333333333333:demo.b@fitpulse.local \
 *     --password 'Demo!Passw0rd' --dry-run
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash as argon2Hash } from '@node-rs/argon2';
import pg from 'pg';

const { Client } = pg;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const API_DIR = path.resolve(SCRIPT_DIR, '..');
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1, outputLen: 32 };

/** 默认演示映射；可用 DEMO_USER_<X>_UUID / DEMO_USER_<X>_EMAIL 或 --user 覆盖 */
const DEFAULT_DEMOS = [
  { label: 'A', uuid: '22222222-2222-4222-8222-222222222222', email: 'demo.a@fitpulse.local' },
  { label: 'B', uuid: '33333333-3333-4333-8333-333333333333', email: 'demo.b@fitpulse.local' },
  { label: 'C', uuid: '44444444-4444-4444-8444-444444444444', email: 'demo.c@fitpulse.local' },
  { label: 'D', uuid: '55555555-5555-4555-8555-555555555555', email: 'demo.d@fitpulse.local' },
];

async function main() {
  await loadEnvFiles();

  if ((process.env.NODE_ENV ?? 'development') === 'production') {
    throw new Error('[bind-demo] 禁止在 production 执行；该脚本仅用于开发/测试环境');
  }
  if (!process.env.DATABASE_URL) {
    throw new Error('[bind-demo] 缺少 DATABASE_URL，请参考仓库根目录 .env.example 配置');
  }

  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    return;
  }

  const password = args.password ?? process.env.DEMO_USER_PASSWORD?.trim();
  if (!password) {
    throw new Error('[bind-demo] 缺少测试账号密码：请传 --password 或设置 DEMO_USER_PASSWORD');
  }
  assertPassword(password);

  const mappings = buildMappings(args.users);
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    application_name: 'fitpulse-bind-demo',
  });
  await client.connect();

  try {
    await client.query('BEGIN');
    const passwordHash = await argon2Hash(password, ARGON2_OPTIONS);
    const summary = [];

    for (const mapping of mappings) {
      summary.push(await bindOne(client, mapping, passwordHash, args.resetPassword));
    }

    const profileCounts = await countProfiles(client, mappings);

    await client.query(args.dryRun ? 'ROLLBACK' : 'COMMIT');

    for (const item of summary) {
      console.log(
        `[bind-demo] ${item.label}  uuid=${item.uuid}  email=${item.email}  ` +
          `动作=${item.action}  历史画像数=${profileCounts.get(item.uuid) ?? 0}`,
      );
    }
    console.log(
      args.dryRun
        ? '[bind-demo] dry-run 完成，已回滚，未写入任何数据'
        : `[bind-demo] 完成：${summary.length} 个测试账号已就绪（密码不落日志）`,
    );
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

async function bindOne(client, mapping, passwordHash, resetPassword) {
  const existing = await client.query('SELECT id, email FROM users WHERE id = $1 OR email = $2', [
    mapping.uuid,
    mapping.email,
  ]);

  if (existing.rows.length === 0) {
    await client.query(
      `INSERT INTO users (id, email, password_hash, status)
       VALUES ($1, $2, $3, 'active')`,
      [mapping.uuid, mapping.email, passwordHash],
    );
    return { ...mapping, action: 'created' };
  }

  if (existing.rows.length > 1) {
    throw new Error(
      `[bind-demo] ${mapping.label}: UUID 与邮箱分别属于两个账号，拒绝自动合并，请人工确认`,
    );
  }

  const row = existing.rows[0];
  if (row.id !== mapping.uuid || row.email !== mapping.email) {
    throw new Error(
      `[bind-demo] ${mapping.label}: 映射冲突——UUID ${mapping.uuid} / 邮箱 ${mapping.email} ` +
        `已被账号 ${row.id} / ${row.email} 占用；为避免把历史数据挂到错误账号，已整体回滚`,
    );
  }

  if (resetPassword) {
    await client.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [
      mapping.uuid,
      passwordHash,
    ]);
    return { ...mapping, action: 'password_reset' };
  }

  return { ...mapping, action: 'exists' };
}

async function countProfiles(client, mappings) {
  const counts = new Map();
  for (const mapping of mappings) {
    const result = await client.query(
      'SELECT count(*)::int AS count FROM profiles WHERE user_id = $1 AND deleted_at IS NULL',
      [mapping.uuid],
    );
    counts.set(mapping.uuid, result.rows[0]?.count ?? 0);
  }
  return counts;
}

function buildMappings(userArgs) {
  const overrides = new Map();
  for (const raw of userArgs) {
    const separator = raw.indexOf('=');
    if (separator <= 0) {
      throw new Error(`[bind-demo] --user 格式应为 <标签>=<uuid>:<email>，收到: ${raw}`);
    }
    const label = raw.slice(0, separator).trim();
    const [uuid, email] = raw.slice(separator + 1).split(':');
    if (!uuid || !email) {
      throw new Error(`[bind-demo] --user 格式应为 <标签>=<uuid>:<email>，收到: ${raw}`);
    }
    overrides.set(label.toUpperCase(), {
      label: label.toUpperCase(),
      uuid: uuid.trim().toLowerCase(),
      email: email.trim().toLowerCase(),
    });
  }

  const base = DEFAULT_DEMOS.map((item) => ({
    label: item.label,
    uuid: (process.env[`DEMO_USER_${item.label}_UUID`] ?? item.uuid).trim().toLowerCase(),
    email: (process.env[`DEMO_USER_${item.label}_EMAIL`] ?? item.email).trim().toLowerCase(),
  }));

  const merged = base.map((item) => overrides.get(item.label) ?? item);
  for (const [label, mapping] of overrides) {
    if (!base.some((item) => item.label === label)) {
      merged.push(mapping);
    }
  }

  for (const mapping of merged) {
    if (!UUID_PATTERN.test(mapping.uuid)) {
      throw new Error(`[bind-demo] ${mapping.label}: UUID 格式非法: ${mapping.uuid}`);
    }
    if (!EMAIL_PATTERN.test(mapping.email) || mapping.email.length > 254) {
      throw new Error(`[bind-demo] ${mapping.label}: 邮箱格式非法: ${mapping.email}`);
    }
  }

  const uuids = new Set(merged.map((item) => item.uuid));
  const emails = new Set(merged.map((item) => item.email));
  if (uuids.size !== merged.length || emails.size !== merged.length) {
    throw new Error('[bind-demo] 映射中存在重复 UUID 或重复邮箱，请检查参数');
  }

  return merged;
}

function assertPassword(password) {
  const issues = [];
  if (password.length < 10) issues.push('至少 10 位');
  if (password.length > 128) issues.push('不超过 128 位');
  if (!/[A-Za-z]/.test(password)) issues.push('包含至少一个字母');
  if (!/[0-9]/.test(password)) issues.push('包含至少一个数字');
  if (issues.length > 0) {
    throw new Error(`[bind-demo] 测试账号密码不满足强度要求：${issues.join('、')}`);
  }
}

function parseArgs(argv) {
  const args = { users: [], password: undefined, resetPassword: false, dryRun: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') {
      // pnpm 会把 `--` 原样透传，直接忽略
      continue;
    }
    if (arg === '--user') {
      args.users.push(requireValue(argv, ++index, '--user'));
    } else if (arg.startsWith('--user=')) {
      args.users.push(arg.slice('--user='.length));
    } else if (arg === '--password') {
      args.password = requireValue(argv, ++index, '--password');
    } else if (arg.startsWith('--password=')) {
      args.password = arg.slice('--password='.length);
    } else if (arg === '--reset-password') {
      args.resetPassword = true;
    } else if (arg === '--dry-run') {
      args.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else {
      throw new Error(`[bind-demo] 未知参数: ${arg}`);
    }
  }
  return args;
}

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (!value || value.startsWith('--')) {
    throw new Error(`[bind-demo] ${flag} 缺少取值`);
  }
  return value;
}

function printUsage() {
  console.log(`用法：
  pnpm --filter @fitpulse/api db:bind-demo-users -- --password '<强密码>' [选项]

选项：
  --user <标签>=<uuid>:<email>   自定义映射，可重复；不传则使用默认 A/B/C/D
  --password <密码>             测试账号密码（或环境变量 DEMO_USER_PASSWORD）
  --reset-password              账号已存在时重置密码（默认不改动已有密码）
  --dry-run                     只预演并在结束时回滚
  --help                        显示帮助

默认映射可用环境变量覆盖：DEMO_USER_A_UUID / DEMO_USER_A_EMAIL（B/C/D 同理）。
脚本只创建/复用 users 行，不修改任何 profiles/plans/workout_sessions 的 user_id。`);
}

/** 与 Nest ConfigModule 一致的就近优先顺序读取 .env（已存在的进程变量优先） */
async function loadEnvFiles() {
  const candidates = [
    path.join(API_DIR, '.env.local'),
    path.join(API_DIR, '.env'),
    path.join(API_DIR, '..', '..', '.env'),
  ];
  for (const file of candidates) {
    let content;
    try {
      content = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const separator = trimmed.indexOf('=');
      if (separator <= 0) continue;
      const key = trimmed.slice(0, separator).trim();
      const value = trimmed
        .slice(separator + 1)
        .trim()
        .replace(/^["']|["']$/g, '');
      if (!(key in process.env)) {
        process.env[key] = value;
      }
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
