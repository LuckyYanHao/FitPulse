#!/usr/bin/env node
/**
 * 小程序账号注销运行时断言（R-USER-002 / 安全复评 B-06 小程序缺口，无需微信开发者工具）。
 * 用最小 wx / Component 桩加载真实组件与工具代码，覆盖：
 * 双入口接线（首页「当前账号」+ 我的画像页）、组件默认收起、勾选 + 确认词双重门禁、
 * DELETE /auth/me 契约与鉴权头、成功/幂等回执清理登录态与缓存并 reLaunch 登录页、
 * 401/429/网络/5xx 失败的可读提示且端侧不清登录态。
 * 说明：本脚本只做逻辑层断言，真机渲染与交互仍需在微信开发者工具中验证。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const miniRoot = join(repoRoot, 'apps', 'mini');
const requireFromHere = createRequire(import.meta.url);

const ERASURE_UTIL = join(miniRoot, 'utils/account-erasure.js');
const COMPONENT_JS = join(miniRoot, 'components', 'account-erasure', 'account-erasure.js');

const ACCESS_KEY = 'fitpulse:auth:access-token';
const REFRESH_KEY = 'fitpulse:auth:refresh-token';
const USER_KEY = 'fitpulse:auth:user';
const LOGIN_PAGE = '/pages/login/login';
const COMPONENT_TAG = 'account-erasure';
const COMPONENT_PATH = '/components/account-erasure/account-erasure';
const ENTRY_PAGES = ['pages/index/index', 'pages/profile-result/profile-result'];

const state = {
  storage: new Map(),
  requests: [],
  navigations: [],
  respond: () => ({ statusCode: 200, data: {} }),
};

let capturedComponent = null;
let assertionCount = 0;

globalThis.getApp = () => ({ globalData: { apiBaseUrl: 'http://localhost:3000' } });
globalThis.getCurrentPages = () => [{ route: 'pages/index/index', options: {} }];
globalThis.Component = (config) => {
  capturedComponent = config;
};

globalThis.wx = {
  request(options) {
    const record = {
      url: options.url,
      method: (options.method || 'GET').toUpperCase(),
      header: options.header || {},
      data: options.data,
      timeout: options.timeout,
    };
    state.requests.push(record);
    const result = state.respond(record);
    if (result && result.networkError) {
      options.fail({ errMsg: result.networkError });
      return;
    }
    options.success(result);
  },
  getStorageSync(key) {
    return state.storage.has(key) ? state.storage.get(key) : '';
  },
  setStorageSync(key, value) {
    state.storage.set(key, value);
  },
  removeStorageSync(key) {
    state.storage.delete(key);
  },
  getStorageInfoSync() {
    return { keys: Array.from(state.storage.keys()), currentSize: 0, limitSize: 10240 };
  },
  reLaunch(options) {
    state.navigations.push(options.url);
  },
  showModal() {},
  showToast() {},
  showLoading() {},
  hideLoading() {},
  navigateTo() {},
  redirectTo() {},
  navigateBack() {},
  stopPullDownRefresh() {},
};

function check(condition, message) {
  assertionCount += 1;
  assert.ok(condition, message);
}

function equal(actual, expected, message) {
  assertionCount += 1;
  assert.equal(actual, expected, message);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function setData(patch) {
  Object.keys(patch).forEach((key) => {
    const segments = key.split('.');
    let target = this.data;
    for (let index = 0; index < segments.length - 1; index += 1) {
      if (target[segments[index]] === null || typeof target[segments[index]] !== 'object') {
        target[segments[index]] = {};
      }
      target = target[segments[index]];
    }
    target[segments[segments.length - 1]] = patch[key];
  });
}

function clearMiniCache() {
  Object.keys(requireFromHere.cache).forEach((key) => {
    if (key.indexOf(miniRoot) === 0) {
      delete requireFromHere.cache[key];
    }
  });
}

function createComponent(modulePath) {
  clearMiniCache();
  capturedComponent = null;
  requireFromHere(modulePath);
  if (!capturedComponent) {
    throw new Error('组件未调用 Component()：' + modulePath);
  }
  const instance = { data: clone(capturedComponent.data), setData };
  const methods = capturedComponent.methods || {};
  Object.keys(methods).forEach((key) => {
    if (typeof methods[key] === 'function') {
      instance[key] = methods[key];
    }
  });
  return instance;
}

async function flush() {
  for (let index = 0; index < 3; index += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

function resetScenario() {
  state.storage.clear();
  state.requests.length = 0;
  state.navigations.length = 0;
  state.respond = () => ({ statusCode: 200, data: {} });
}

function seedSession() {
  state.storage.set(ACCESS_KEY, 'access-token-1');
  state.storage.set(REFRESH_KEY, 'refresh-token-1');
  state.storage.set(USER_KEY, { id: 'user-1', email: 'runner@example.com' });
  // 本应用命名空间下的页面缓存，注销后应一并清掉
  state.storage.set('fitpulse:plan:cache', { planId: 'plan-1' });
  // 非本应用命名空间的键不得被误删
  state.storage.set('wechat:session', 'keep-me');
}

function receipt(overrides) {
  return Object.assign(
    {
      receiptId: '7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
      userId: 'user-1',
      profileId: '6f1f0f4e-2d6a-4c0f-9a5e-1a2b3c4d5e6f',
      erased: true,
      alreadyErased: false,
      requestedAt: '2026-12-23T02:00:00.000Z',
      completedAt: '2026-12-23T02:00:00.180Z',
      scope: ['users', 'refresh_tokens', 'profile', 'plans', 'workout_sessions'],
      deleted: {
        users: 1,
        profiles: 1,
        plans: 2,
        workoutSessions: 9,
        workoutSetLogs: 72,
        workoutSafetyEvents: 1,
        refreshTokens: 1,
      },
    },
    overrides,
  );
}

function errorResponse(status, code, message) {
  return { statusCode: status, data: { error: { code, message, requestId: 'req-' + status } } };
}

function fitpulseKeys() {
  return Array.from(state.storage.keys()).filter((key) => key.indexOf('fitpulse:') === 0);
}

function readPageFile(page, ext) {
  return readFileSync(join(miniRoot, `${page}${ext}`), 'utf8');
}

/** 勾选并输入确认词，模拟用户完成二次确认 */
function confirmOnComponent(component) {
  component.openPanel();
  component.toggleAck();
  component.onPhraseInput({ detail: { value: '注销我的账号' } });
}

/** 双入口接线：首页「当前账号」与我的画像页必须共用同一组件，不得各写一套 */
function runWiringScenario() {
  const componentDir = join(miniRoot, 'components', 'account-erasure');
  ['.js', '.json', '.wxml', '.wxss'].forEach((ext) => {
    check(
      existsSync(join(componentDir, `account-erasure${ext}`)),
      `接线：注销组件缺少 account-erasure${ext}`,
    );
  });

  const componentConfig = JSON.parse(
    readFileSync(join(componentDir, 'account-erasure.json'), 'utf8'),
  );
  equal(componentConfig.component, true, '接线：组件 json 应声明 component=true');

  ENTRY_PAGES.forEach((page) => {
    const pageConfig = JSON.parse(readPageFile(page, '.json'));
    equal(
      pageConfig.usingComponents && pageConfig.usingComponents[COMPONENT_TAG],
      COMPONENT_PATH,
      `接线：${page} 应注册注销组件`,
    );
    const wxml = readPageFile(page, '.wxml');
    check(wxml.indexOf(`<${COMPONENT_TAG}`) >= 0, `接线：${page} 应挂载注销入口`);
  });

  const indexWxml = readPageFile('pages/index/index', '.wxml');
  check(
    indexWxml.indexOf('当前账号') >= 0 &&
      indexWxml.indexOf('当前账号') < indexWxml.indexOf('<account-erasure'),
    '接线：首页注销入口应位于「当前账号」卡片之后，未建档用户可直接触达',
  );

  const resultJs = readPageFile('pages/profile-result/profile-result', '.js');
  const resultWxml = readPageFile('pages/profile-result/profile-result', '.wxml');
  check(
    resultJs.indexOf('submitErasure') < 0 && resultWxml.indexOf('erase-panel') < 0,
    '接线：我的画像页不得保留第二套注销实现（应复用组件）',
  );
}

async function runUtilScenario() {
  resetScenario();
  clearMiniCache();
  const util = requireFromHere(ERASURE_UTIL);

  equal(util.CONFIRM_PHRASE, '注销我的账号', '工具：确认词应与 Web 端一致');
  equal(util.canSubmit(false, '注销我的账号'), false, '工具：未勾选不可提交');
  equal(util.canSubmit(true, '注销'), false, '工具：确认词不完整不可提交');
  equal(util.canSubmit(true, ' 注销我的账号 '), true, '工具：确认词应允许首尾空白');
  equal(
    util.isErased({ statusCode: 200, data: { erased: true } }),
    true,
    '工具：erased=true 视为成功',
  );
  equal(
    util.isErased({ statusCode: 200, data: { erased: false, alreadyErased: true } }),
    true,
    '工具：alreadyErased=true 视为成功',
  );
  equal(util.isErased({ statusCode: 500, data: {} }), false, '工具：非 200 不视为成功');
  equal(
    util.isErased({ statusCode: 200, data: { erased: false, alreadyErased: false } }),
    false,
    '工具：未删除也未幂等命中不视为成功',
  );
  check(util.SCOPE_LABELS.length >= 5, '工具：删除范围文案应覆盖画像/计划/训练记录');
}

async function runGuardScenario() {
  resetScenario();
  const component = createComponent(COMPONENT_JS);

  equal(component.data.open, false, '危险区：默认应收起，避免误触');
  equal(component.data.canSubmit, false, '危险区：初始不可提交');
  equal(component.data.confirmPhrase, '注销我的账号', '危险区：确认词应为「注销我的账号」');

  component.openPanel();
  equal(component.data.open, true, '危险区：点击入口应展开二次确认面板');

  // 未勾选、未输入确认词：不允许提交且不发请求
  component.submit();
  check(component.data.error.length > 0, '门禁：未完成二次确认应提示原因');
  equal(state.requests.length, 0, '门禁：未完成二次确认不得发起注销请求');

  // 仅勾选仍不可提交
  component.toggleAck();
  equal(component.data.acknowledged, true, '门禁：应记录勾选状态');
  equal(component.data.canSubmit, false, '门禁：仅勾选不可提交');
  component.submit();
  equal(state.requests.length, 0, '门禁：仅勾选不得发起注销请求');

  // 确认词不完整仍不可提交
  component.onPhraseInput({ detail: { value: '注销' } });
  equal(component.data.canSubmit, false, '门禁：确认词不完整不可提交');
  component.submit();
  equal(state.requests.length, 0, '门禁：确认词不完整不得发起注销请求');

  // 勾选 + 完整确认词才放行
  component.onPhraseInput({ detail: { value: '注销我的账号' } });
  equal(component.data.canSubmit, true, '门禁：勾选且确认词一致才可提交');

  component.closePanel();
  equal(component.data.open, false, '门禁：取消应收起面板');
  equal(component.data.acknowledged, false, '门禁：取消应重置勾选');
  equal(component.data.phrase, '', '门禁：取消应清空确认词');
}

async function runSuccessScenario() {
  resetScenario();
  seedSession();
  state.respond = () => ({ statusCode: 200, data: receipt() });

  const component = createComponent(COMPONENT_JS);
  confirmOnComponent(component);
  component.submit();

  equal(component.data.busy, true, '成功：提交中应置为注销中，防止重复提交');
  await flush();

  equal(state.requests.length, 1, '成功：应只发起一次注销请求');
  const request = state.requests[0];
  equal(request.method, 'DELETE', '成功：注销必须使用 DELETE');
  check(request.url.endsWith('/api/v1/auth/me'), '成功：应调用 DELETE /api/v1/auth/me');
  equal(
    request.header.Authorization,
    'Bearer access-token-1',
    '成功：应复用现有登录态（Bearer 令牌）',
  );
  check(!('X-User-Id' in request.header), '成功：不得回退到 X-User-Id 身份头');
  equal(request.timeout, 15000, '成功：级联删除应放宽超时到 15s');

  check(fitpulseKeys().length === 0, '成功：应清除全部 fitpulse: 登录态与缓存');
  equal(state.storage.get('wechat:session'), 'keep-me', '成功：不得误删非本应用缓存');
  equal(state.navigations[state.navigations.length - 1], LOGIN_PAGE, '成功：应 reLaunch 到登录页');
  equal(component.data.error, '', '成功：不应残留错误提示');
}

async function runIdempotentScenario() {
  resetScenario();
  seedSession();
  state.respond = () => ({
    statusCode: 200,
    data: receipt({ erased: false, alreadyErased: true }),
  });

  const component = createComponent(COMPONENT_JS);
  confirmOnComponent(component);
  component.submit();
  await flush();

  equal(state.requests.length, 1, '幂等：应发起一次注销请求');
  check(fitpulseKeys().length === 0, '幂等：alreadyErased=true 同样应清除登录态与缓存');
  equal(
    state.navigations[state.navigations.length - 1],
    LOGIN_PAGE,
    '幂等：alreadyErased=true 同样应回到登录页',
  );
}

async function runUnauthorizedScenario() {
  resetScenario();
  seedSession();
  state.respond = (request) => {
    if (request.url.indexOf('/api/v1/auth/refresh') >= 0) {
      return {
        statusCode: 200,
        data: {
          tokenType: 'Bearer',
          accessToken: 'access-token-2',
          accessTokenExpiresAt: '2026-12-23T02:15:00.000Z',
          expiresInSec: 900,
          refreshToken: 'refresh-token-2',
          refreshTokenExpiresAt: '2026-12-30T02:00:00.000Z',
        },
      };
    }
    return errorResponse(401, 'UNAUTHENTICATED', '登录状态已失效');
  };

  const component = createComponent(COMPONENT_JS);
  confirmOnComponent(component);
  component.submit();
  await flush();

  equal(state.requests.length, 3, '401：应先刷新令牌再续传一次注销请求');
  equal(state.requests[0].method, 'DELETE', '401：首个请求仍是注销');
  check(state.requests[1].url.indexOf('/api/v1/auth/refresh') >= 0, '401：应走现有单飞刷新');
  equal(state.requests[2].method, 'DELETE', '401：刷新后应续传注销请求');
  equal(
    state.requests[2].header.Authorization,
    'Bearer access-token-2',
    '401：续传应使用刷新后的令牌',
  );

  check(component.data.error.indexOf('401') >= 0, '401：提示应含状态码便于定位');
  check(component.data.error.indexOf('本次未删除任何数据') >= 0, '401：应明确本次未删除数据');
  equal(component.data.busy, false, '401：失败后应恢复可操作状态');
  equal(component.data.canSubmit, true, '401：失败后允许重试');
  equal(state.navigations.length, 0, '401：端侧不应跳转登录页');
  equal(state.storage.get(ACCESS_KEY), 'access-token-2', '401：端侧不得清理已刷新的登录态');
  check(state.storage.has(REFRESH_KEY), '401：refresh token 应保留');
}

async function runRateLimitedScenario() {
  resetScenario();
  seedSession();
  state.respond = () => errorResponse(429, 'RATE_LIMITED', '操作过于频繁，请稍后再试');

  const component = createComponent(COMPONENT_JS);
  confirmOnComponent(component);
  component.submit();
  await flush();

  equal(state.requests.length, 1, '429：限流不应触发重试或刷新');
  check(component.data.error.indexOf('429') >= 0, '429：提示应含状态码');
  check(component.data.error.indexOf('未删除任何数据') >= 0, '429：应明确本次未删除数据');
  equal(state.storage.get(ACCESS_KEY), 'access-token-1', '429：不得清理登录态');
  equal(state.navigations.length, 0, '429：不得跳转登录页');
  equal(component.data.busy, false, '429：失败后应恢复可操作状态');
}

async function runNetworkScenario() {
  resetScenario();
  seedSession();
  state.respond = () => ({ networkError: 'request:fail timeout' });

  const component = createComponent(COMPONENT_JS);
  confirmOnComponent(component);
  component.submit();
  await flush();

  equal(state.requests.length, 1, '网络：失败不应自动重试');
  check(component.data.error.indexOf('网络连接失败') >= 0, '网络：应给出可读网络提示');
  check(component.data.error.indexOf('账号尚未注销') >= 0, '网络：应说明账号尚未注销');
  equal(state.storage.get(ACCESS_KEY), 'access-token-1', '网络：不得清理登录态');
  equal(state.navigations.length, 0, '网络：不得跳转登录页');
  equal(component.data.busy, false, '网络：失败后应恢复可操作状态');
  equal(component.data.canSubmit, true, '网络：失败后允许重试');
}

async function runServerErrorScenario() {
  resetScenario();
  seedSession();
  state.respond = () => errorResponse(500, 'INTERNAL_ERROR', '服务暂时不可用');

  const component = createComponent(COMPONENT_JS);
  confirmOnComponent(component);
  component.submit();
  await flush();

  check(component.data.error.indexOf('500') >= 0, '5xx：提示应含状态码');
  check(component.data.error.indexOf('账号尚未注销') >= 0, '5xx：应说明账号尚未注销');
  equal(state.storage.get(ACCESS_KEY), 'access-token-1', '5xx：不得清理登录态');
  equal(state.navigations.length, 0, '5xx：不得跳转登录页');
}

const scenarios = [
  ['双入口接线', runWiringScenario],
  ['注销工具', runUtilScenario],
  ['二次确认门禁', runGuardScenario],
  ['注销成功', runSuccessScenario],
  ['幂等回执', runIdempotentScenario],
  ['401 失败', runUnauthorizedScenario],
  ['429 限流', runRateLimitedScenario],
  ['网络失败', runNetworkScenario],
  ['服务端 5xx', runServerErrorScenario],
];

for (const [name, scenario] of scenarios) {
  await scenario();
  console.info(`[check-mini-erasure] ${name}断言通过`);
}

console.info(
  `[check-mini-erasure] 校验通过：${scenarios.length} 个场景，${assertionCount} 项运行时断言通过`,
);
