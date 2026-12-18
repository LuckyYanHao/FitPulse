#!/usr/bin/env node
/**
 * 开发环境种子数据（ADR-001 D2）。
 *
 * 安全约束：
 * - NODE_ENV=production 时直接拒绝执行，防止把虚构样例写进生产库。
 * - 种子只写 S1/S2 数据，不含任何 S3/S4 健康信息，也不含真实用户数据。
 *
 * 用法：pnpm --filter @fitpulse/api db:seed
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const API_DIR = path.resolve(SCRIPT_DIR, '..');
const SEEDS_DIR = path.join(API_DIR, 'db', 'seeds');

async function main() {
  await loadEnvFiles();

  if ((process.env.NODE_ENV ?? 'development') === 'production') {
    throw new Error('[seed] 禁止在 production 执行种子脚本');
  }
  if (!process.env.DATABASE_URL) {
    throw new Error('[seed] 缺少 DATABASE_URL，请参考仓库根目录 .env.example 配置');
  }

  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    application_name: 'fitpulse-seed',
  });
  await client.connect();

  try {
    const files = (await readdir(SEEDS_DIR))
      .filter((name) => name.endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b));

    for (const name of files) {
      const sql = await readFile(path.join(SEEDS_DIR, name), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('COMMIT');
        console.log(`[seed] 已执行 ${name}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    console.log(`[seed] 完成，共 ${files.length} 个种子文件`);
  } finally {
    await client.end();
  }
}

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
