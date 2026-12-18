#!/usr/bin/env node
/**
 * FitPulse 轻量迁移 runner（ADR-001 D2）。
 *
 * 用法（在仓库根目录）：
 *   pnpm --filter @fitpulse/api db:migrate     # 应用全部未执行迁移
 *   pnpm --filter @fitpulse/api db:rollback    # 回滚最近一次迁移（可加次数：db:rollback -- 2）
 *   pnpm --filter @fitpulse/api db:status      # 查看已应用 / 待应用
 *
 * 设计要点：
 * - 迁移文件命名 NNNN_name.sql，回滚文件 NNNN_name.down.sql，按版本号升序执行。
 * - schema_migrations 记录版本与 checksum：已应用文件被改动会直接报错，避免环境漂移。
 * - 执行期间持有 pg_advisory_lock，多实例并发部署时只有一个实例真正执行。
 * - 每个迁移在独立事务内执行，失败则整体回滚，不留下半套结构。
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const API_DIR = path.resolve(SCRIPT_DIR, '..');
const MIGRATIONS_DIR = path.join(API_DIR, 'db', 'migrations');
const ADVISORY_LOCK_KEY = 913001;
const UP_FILE_PATTERN = /^(\d{4})_[a-z0-9_]+\.sql$/;
const DOWN_SUFFIX = '.down.sql';

async function main() {
  const [command = 'up', ...rest] = process.argv.slice(2);
  await loadEnvFiles();

  if (!process.env.DATABASE_URL) {
    console.error('[migrate] 缺少 DATABASE_URL，请参考仓库根目录 .env.example 配置');
    process.exitCode = 1;
    return;
  }

  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    application_name: 'fitpulse-migrate',
  });
  await client.connect();

  try {
    await client.query(`SELECT pg_advisory_lock(${ADVISORY_LOCK_KEY})`);
    await ensureMigrationTable(client);

    if (command === 'up') {
      await up(client);
    } else if (command === 'down') {
      await down(client, Number.parseInt(rest[0] ?? '1', 10));
    } else if (command === 'status') {
      await status(client);
    } else {
      console.error(`[migrate] 未知命令: ${command}（可用: up | down | status）`);
      process.exitCode = 1;
    }
  } finally {
    await client.query(`SELECT pg_advisory_unlock(${ADVISORY_LOCK_KEY})`).catch(() => undefined);
    await client.end();
  }
}

async function ensureMigrationTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    text PRIMARY KEY,
      name       text NOT NULL,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function listMigrationFiles() {
  const entries = await readdir(MIGRATIONS_DIR, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && UP_FILE_PATTERN.test(entry.name))
    .map((entry) => ({
      version: UP_FILE_PATTERN.exec(entry.name)[1],
      name: entry.name,
      file: path.join(MIGRATIONS_DIR, entry.name),
    }))
    .sort((a, b) => a.version.localeCompare(b.version));
}

async function readChecksum(file) {
  const sql = await readFile(file, 'utf8');
  return { sql, checksum: createHash('sha256').update(sql).digest('hex') };
}

async function loadApplied(client) {
  const result = await client.query('SELECT version, name, checksum FROM schema_migrations');
  return new Map(result.rows.map((row) => [row.version, row]));
}

async function up(client) {
  const files = await listMigrationFiles();
  const applied = await loadApplied(client);
  let executed = 0;

  for (const file of files) {
    const { sql, checksum } = await readChecksum(file.file);
    const record = applied.get(file.version);

    if (record) {
      if (record.checksum !== checksum) {
        throw new Error(
          `[migrate] 迁移 ${file.name} 已应用但内容发生变化（checksum 不一致），` +
            '请新增迁移而不是修改历史迁移',
        );
      }
      continue;
    }

    await runInTransaction(client, async () => {
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
        [file.version, file.name, checksum],
      );
    });
    executed += 1;
    console.log(`[migrate] 已应用 ${file.name}`);
  }

  console.log(executed === 0 ? '[migrate] 无待应用迁移' : `[migrate] 完成，共 ${executed} 个迁移`);
}

async function down(client, steps) {
  if (!Number.isInteger(steps) || steps < 1) {
    throw new Error('[migrate] 回滚次数必须是正整数');
  }

  const applied = await loadApplied(client);
  const versions = [...applied.keys()].sort((a, b) => b.localeCompare(a)).slice(0, steps);
  if (versions.length === 0) {
    console.log('[migrate] 没有可回滚的迁移');
    return;
  }

  for (const version of versions) {
    const record = applied.get(version);
    const downFile = path.join(
      MIGRATIONS_DIR,
      `${version}_${stripPrefix(record.name)}${DOWN_SUFFIX}`,
    );
    const sql = await readFile(downFile, 'utf8');

    await runInTransaction(client, async () => {
      await client.query(sql);
      await client.query('DELETE FROM schema_migrations WHERE version = $1', [version]);
    });
    console.log(`[migrate] 已回滚 ${path.basename(downFile)}`);
  }
}

async function status(client) {
  const files = await listMigrationFiles();
  const applied = await loadApplied(client);

  for (const file of files) {
    const state = applied.has(file.version) ? 'applied' : 'pending';
    console.log(`${file.version}  ${state.padEnd(8)} ${file.name}`);
  }
}

async function runInTransaction(client, work) {
  await client.query('BEGIN');
  try {
    await work();
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

/** 0001_create_profiles.sql -> create_profiles（用于拼回滚文件名） */
function stripPrefix(fileName) {
  return fileName.replace(/^\d{4}_/, '').replace(/\.sql$/, '');
}

/**
 * 与 Nest ConfigModule 一致的就近优先顺序读取 .env，
 * 已存在的进程环境变量优先（CI/容器注入不被覆盖）。
 */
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
