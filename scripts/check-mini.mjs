#!/usr/bin/env node
/**
 * 微信小程序骨架静态校验（无需安装微信开发者工具）：
 * 1) 所有 JSON 可解析；2) 所有 JS 语法合法；3) app.json 声明的页面文件齐备。
 * 说明：本脚本只做静态检查，真机/模拟器渲染仍需在微信开发者工具中验证。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const miniRoot = join(repoRoot, 'apps', 'mini');
const errors = [];
let jsonCount = 0;
let jsCount = 0;

function walk(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const fullPath = join(dir, entry);
    return statSync(fullPath).isDirectory() ? walk(fullPath) : [fullPath];
  });
}

if (!existsSync(miniRoot)) {
  console.error('[check-mini] 未找到 apps/mini 目录');
  process.exit(1);
}

for (const file of walk(miniRoot)) {
  const displayPath = relative(repoRoot, file).split(sep).join('/');

  if (extname(file) === '.json') {
    try {
      JSON.parse(readFileSync(file, 'utf8'));
      jsonCount += 1;
    } catch (error) {
      errors.push(`${displayPath}: JSON 解析失败 -> ${error.message}`);
    }
  }

  if (extname(file) === '.js') {
    try {
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
      jsCount += 1;
    } catch (error) {
      const detail = error.stderr ? error.stderr.toString().trim() : error.message;
      errors.push(`${displayPath}: JS 语法错误 -> ${detail}`);
    }
  }
}

const appJsonPath = join(miniRoot, 'app.json');
let pageCount = 0;
if (!existsSync(appJsonPath)) {
  errors.push('apps/mini/app.json 缺失');
} else {
  const appConfig = JSON.parse(readFileSync(appJsonPath, 'utf8'));
  const pages = Array.isArray(appConfig.pages) ? appConfig.pages : [];
  pageCount = pages.length;
  for (const page of pages) {
    for (const ext of ['.js', '.json', '.wxml']) {
      if (!existsSync(join(miniRoot, `${page}${ext}`))) {
        errors.push(`页面文件缺失: apps/mini/${page}${ext}`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error('[check-mini] 校验失败：');
  for (const message of errors) {
    console.error(`  - ${message}`);
  }
  process.exit(1);
}

console.info(
  `[check-mini] 校验通过：${pageCount} 个页面，${jsonCount} 个 JSON，${jsCount} 个 JS 语法合法`,
);
