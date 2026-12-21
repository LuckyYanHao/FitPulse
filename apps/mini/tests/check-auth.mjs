#!/usr/bin/env node
/**
 * 小程序登录态运行时断言（R-USER-001，无需微信开发者工具）。
 * 用最小 wx / Page 桩加载真实 utils 与页面代码，覆盖：
 * 登录成功落库、401 刷新续传、刷新失败跳登录、退出清理、并发刷新单飞、
 * 页面守卫、注册确认密码与登录回跳、首页账号展示与退出入口。
 * 说明：本脚本只做逻辑层断言，真机渲染仍需在微信开发者工具中验证。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const miniRoot = fileURLToPath(new URL('..', import.meta.url));
const requireFromHere = createRequire(import.meta.url);

const REQUEST_PATH = join(miniRoot, 'utils/request.js');
const AUTH_PATH = join(miniRoot, 'utils/auth.js');
const LOGIN_PAGE_PATH = join(miniRoot, 'pages/login/login.js');
const INDEX_PAGE_PATH = join(miniRoot, 'pages/index/index.js');

const ACCESS_KEY = 'fitpulse:auth:access-token';
const REFRESH_KEY = 'fitpulse:auth:refresh-token';
const USER_KEY = 'fitpulse:auth:user';

let assertionCount = 0;
let capturedPage = null;

const state = {
  storage: new Map(),
  requests: [],
  headers: [],
  allHeaders: [],
  navigations: [],
  pages: [{ route: 'pages/history/history', options: { x: '1' } }],
  respond: () => ({ statusCode: 200, data: {} }),
  autoConfirm: false,
};

globalThis.getApp = () => ({ globalData: { apiBaseUrl: 'http://localhost:3000' } });
globalThis.getCurrentPages = () => state.pages;
globalThis.Page = (config) => {
  capturedPage = config;
};

globalThis.wx = {
  request(options) {
    const record = {
      url: options.url,
      method: (options.method || 'GET').toUpperCase(),
      header: options.header || {},
      data: options.data,
    };
    state.requests.push(record);
    state.headers.push(record.header);
    state.allHeaders.push(record.header);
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
  reLaunch(options) {
    state.navigations.push(options.url);
    if (options.complete) {
      options.complete();
    }
  },
  showModal(options) {
    if (state.autoConfirm && options.success) {
      options.success({ confirm: true, cancel: false });
    }
  },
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

/** 每个场景重新加载模块，重置单飞与跳转闸门等模块级状态 */
function loadUtils() {
  clearMiniCache();
  return {
    api: requireFromHere(REQUEST_PATH),
    auth: requireFromHere(AUTH_PATH),
  };
}

function createPage(modulePath) {
  clearMiniCache();
  capturedPage = null;
  requireFromHere(modulePath);
  if (!capturedPage) {
    throw new Error('页面未调用 Page()：' + modulePath);
  }
  const instance = { data: clone(capturedPage.data), setData };
  Object.keys(capturedPage).forEach((key) => {
    if (typeof capturedPage[key] === 'function') {
      instance[key] = capturedPage[key];
    }
  });
  return instance;
}

function flush() {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function resetScenario() {
  state.storage.clear();
  state.requests.length = 0;
  state.headers.length = 0;
  state.navigations.length = 0;
  state.pages = [{ route: 'pages/history/history', options: { x: '1' } }];
  state.respond = () => ({ statusCode: 200, data: {} });
  state.autoConfirm = false;
}

function seedTokens(accessToken, refreshToken) {
  state.storage.set(ACCESS_KEY, accessToken);
  state.storage.set(REFRESH_KEY, refreshToken);
  state.storage.set(USER_KEY, { id: 'user-1', email: 'user@example.com' });
}

function ok(data, statusCode = 200) {
  return { statusCode, data };
}

function tokenBundle(accessToken, refreshToken) {
  return {
    tokenType: 'Bearer',
    accessToken,
    accessTokenExpiresAt: '2026-12-21T10:15:00.000Z',
    expiresInSec: 900,
    refreshToken,
    refreshTokenExpiresAt: '2026-12-28T10:00:00.000Z',
  };
}

function authSession(accessToken, refreshToken) {
  return ok(
    {
      user: {
        id: 'user-1',
        email: 'user@example.com',
        status: 'active',
        createdAt: '2026-12-21T10:00:00.000Z',
        updatedAt: '2026-12-21T10:00:00.000Z',
      },
      tokens: tokenBundle(accessToken, refreshToken),
    },
    200,
  );
}

function refreshCalls() {
  return state.requests.filter((item) => item.url.indexOf('/api/v1/auth/refresh') >= 0).length;
}

async function runLoginSuccessScenario() {
  resetScenario();
  const { api, auth } = loadUtils();
  state.respond = (record) => {
    if (record.url.indexOf('/api/v1/auth/login') >= 0) {
      return authSession('access-login', 'refresh-login');
    }
    if (record.url.indexOf('/api/v1/auth/me') >= 0) {
      return ok({ id: 'user-1', email: 'user@example.com' });
    }
    return ok({});
  };

  const response = await auth.login('user@example.com', 'Passw0rd1234');

  equal(response.statusCode, 200, '登录成功：应返回 200');
  equal(state.storage.get(ACCESS_KEY), 'access-login', '登录成功：应保存 accessToken');
  equal(state.storage.get(REFRESH_KEY), 'refresh-login', '登录成功：应保存 refreshToken');
  equal((state.storage.get(USER_KEY) || {}).email, 'user@example.com', '登录成功：应缓存账号邮箱');
  equal(state.requests[0].method, 'POST', '登录成功：登录必须 POST');
  check(
    !state.requests[0].header.Authorization,
    '登录成功：未登录时登录请求不得携带 Authorization',
  );
  check(!('X-User-Id' in state.requests[0].header), '登录成功：不得再使用 X-User-Id');

  const me = await api.getMe();
  equal(me.statusCode, 200, '登录成功：登录后 /auth/me 应可用');
  equal(
    state.requests[1].header.Authorization,
    'Bearer access-login',
    '登录成功：业务请求应带 Bearer accessToken',
  );
  equal((state.storage.get(USER_KEY) || {}).email, 'user@example.com', '登录成功：邮箱保持不变');
}

async function runRefreshRetryScenario() {
  resetScenario();
  seedTokens('access-old', 'refresh-old');
  const { api } = loadUtils();
  state.respond = (record) => {
    if (record.url.indexOf('/api/v1/auth/refresh') >= 0) {
      return ok(tokenBundle('access-new', 'refresh-new'));
    }
    if (record.url.indexOf('/api/v1/profiles/me') >= 0) {
      return record.header.Authorization === 'Bearer access-new'
        ? ok({ id: 'profile-1' })
        : ok({ error: { code: 'UNAUTHENTICATED', message: '登录状态已失效' } }, 401);
    }
    return ok({});
  };

  const response = await api.getMyProfile();

  equal(response.statusCode, 200, '401 刷新：续传后应返回业务成功');
  equal(response.data.id, 'profile-1', '401 刷新：应返回续传结果');
  equal(state.requests.length, 3, '401 刷新：应为 原请求 + 刷新 + 续传 三次请求');
  check(state.requests[1].url.indexOf('/api/v1/auth/refresh') >= 0, '401 刷新：第二次应为刷新请求');
  equal(state.requests[1].method, 'POST', '401 刷新：刷新必须 POST');
  equal(
    (state.requests[1].data || {}).refreshToken,
    'refresh-old',
    '401 刷新：应使用本地 refreshToken',
  );
  equal(
    state.requests[2].header.Authorization,
    'Bearer access-new',
    '401 刷新：续传应使用新 accessToken',
  );
  equal(state.storage.get(ACCESS_KEY), 'access-new', '401 刷新：应更新本地 accessToken');
  equal(state.storage.get(REFRESH_KEY), 'refresh-new', '401 刷新：应更新旋转后的 refreshToken');
}

async function runRefreshFailureScenario() {
  resetScenario();
  seedTokens('access-old', 'refresh-old');
  const { api } = loadUtils();
  state.respond = (record) => {
    if (record.url.indexOf('/api/v1/auth/refresh') >= 0) {
      return ok({ error: { code: 'UNAUTHENTICATED', message: '登录状态已失效' } }, 401);
    }
    return ok({ error: { code: 'UNAUTHENTICATED', message: '登录状态已失效' } }, 401);
  };

  let failure = null;
  try {
    await api.getMyProfile();
  } catch (error) {
    failure = error;
  }

  check(failure, '刷新失败：原请求应被拒绝');
  equal(failure.isAuthError, true, '刷新失败：应标记为登录态失效错误');
  equal(state.storage.size, 0, '刷新失败：应清理全部本地令牌');
  equal(state.navigations.length, 1, '刷新失败：应只跳一次登录页');
  check(
    state.navigations[0].indexOf('/pages/login/login?redirect=') === 0,
    '刷新失败：应跳登录页并携带回跳参数',
  );
  const redirect = decodeURIComponent(state.navigations[0].split('redirect=')[1] || '');
  equal(redirect, '/pages/history/history?x=1', '刷新失败：回跳目标应为原页面完整路径');
}

async function runLogoutScenario() {
  resetScenario();
  seedTokens('access-1', 'refresh-1');
  const { auth } = loadUtils();
  state.respond = (record) =>
    record.url.indexOf('/api/v1/auth/logout') >= 0 ? { statusCode: 204, data: null } : ok({});

  const response = await auth.logout();

  equal(response.statusCode, 204, '退出登录：应调用 /auth/logout');
  equal(state.requests[0].method, 'POST', '退出登录：登出必须 POST');
  equal(
    (state.requests[0].data || {}).refreshToken,
    'refresh-1',
    '退出登录：应携带 refreshToken 吊销',
  );
  equal(state.storage.size, 0, '退出登录：应清理全部本地登录态');

  resetScenario();
  seedTokens('access-1', 'refresh-1');
  const second = loadUtils();
  state.respond = () => ({ networkError: 'request:fail timeout' });
  let failure = null;
  try {
    await second.auth.logout();
  } catch (error) {
    failure = error;
  }
  check(failure, '退出登录：网络失败应抛出错误');
  equal(state.storage.size, 0, '退出登录：网络失败也必须清理本地登录态');
}

async function runConcurrentRefreshScenario() {
  resetScenario();
  seedTokens('access-old', 'refresh-old');
  const { api } = loadUtils();
  let refreshCount = 0;
  state.respond = (record) => {
    if (record.url.indexOf('/api/v1/auth/refresh') >= 0) {
      refreshCount += 1;
      return ok(tokenBundle('access-new', 'refresh-new'));
    }
    if (record.header.Authorization === 'Bearer access-new') {
      return ok({ items: [], hasMore: false });
    }
    return ok({ error: { code: 'UNAUTHENTICATED', message: '登录状态已失效' } }, 401);
  };

  const results = await Promise.all([api.getMyProfile(), api.getCurrentPlan()]);

  equal(refreshCount, 1, '并发刷新：两个 401 只能触发一次刷新');
  equal(refreshCalls(), 1, '并发刷新：刷新请求数应为 1');
  equal(results[0].statusCode, 200, '并发刷新：第一个请求续传成功');
  equal(results[1].statusCode, 200, '并发刷新：第二个请求续传成功');
  equal(state.requests.length, 5, '并发刷新：应为 2 原请求 + 1 刷新 + 2 续传');
}

async function runLoginNoRefreshScenario() {
  resetScenario();
  const { auth } = loadUtils();
  state.respond = () =>
    ok({ error: { code: 'INVALID_CREDENTIALS', message: '邮箱或密码不正确' } }, 401);

  const response = await auth.login('user@example.com', 'wrong-password');

  equal(response.statusCode, 401, '登录失败：应原样返回 401');
  equal(refreshCalls(), 0, '登录失败：不得触发 refresh');
  equal(state.storage.size, 0, '登录失败：不得写入登录态');
}

async function runGuardScenario() {
  resetScenario();
  state.pages = [{ route: 'pages/plan/plan', options: {} }];
  const { auth } = loadUtils();

  const passed = auth.guardPage();

  equal(passed, false, '页面守卫：无令牌应判定未登录');
  equal(state.requests.length, 0, '页面守卫：无令牌时不得发起业务请求');
  equal(state.navigations.length, 1, '页面守卫：无令牌应跳登录页');
  equal(
    state.navigations[0],
    '/pages/login/login?redirect=%2Fpages%2Fplan%2Fplan',
    '页面守卫：应携带当前页面作为登录后回跳目标',
  );
}

async function runRegisterPageScenario() {
  resetScenario();
  const page = createPage(LOGIN_PAGE_PATH);
  page.onLoad({ redirect: encodeURIComponent('/pages/history/history?x=1') });
  page.switchMode({ currentTarget: { dataset: { mode: 'register' } } });
  page.onInput({
    currentTarget: { dataset: { field: 'email' } },
    detail: { value: 'user@example.com' },
  });
  page.onInput({
    currentTarget: { dataset: { field: 'password' } },
    detail: { value: 'Passw0rd1234' },
  });
  page.onInput({
    currentTarget: { dataset: { field: 'confirmPassword' } },
    detail: { value: 'Passw0rd9999' },
  });

  page.submit();
  await flush();

  equal(state.requests.length, 0, '注册页：两次密码不一致时不得发起请求');
  check(page.data.errors.confirmPassword, '注册页：应提示确认密码不一致');

  page.onInput({
    currentTarget: { dataset: { field: 'confirmPassword' } },
    detail: { value: 'Passw0rd1234' },
  });
  state.respond = (record) =>
    record.url.indexOf('/api/v1/auth/register') >= 0
      ? ok(
          {
            user: { id: 'user-1', email: 'user@example.com' },
            tokens: tokenBundle('access-register', 'refresh-register'),
          },
          201,
        )
      : ok({});

  page.submit();
  await flush();

  equal(state.storage.get(ACCESS_KEY), 'access-register', '注册页：注册成功应保存令牌');
  equal(state.navigations[0], '/pages/history/history?x=1', '注册页：登录后应回原页面');
}

async function runHomeAccountScenario() {
  resetScenario();
  seedTokens('access-1', 'refresh-1');
  state.autoConfirm = true;
  state.respond = (record) => {
    if (record.url.indexOf('/api/v1/auth/me') >= 0) {
      return ok({ id: 'user-1', email: 'user@example.com' });
    }
    if (record.url.indexOf('/api/v1/health') >= 0) {
      return ok({ service: 'fitpulse-api', version: '0.1.0', uptimeSeconds: 12 });
    }
    if (record.url.indexOf('/api/v1/auth/logout') >= 0) {
      return { statusCode: 204, data: null };
    }
    return ok({});
  };

  const page = createPage(INDEX_PAGE_PATH);
  page.onLoad();
  await flush();

  equal(page.data.accountEmail, 'user@example.com', '首页：应展示当前账号邮箱');
  check(
    state.requests.some((item) => item.url.indexOf('/api/v1/auth/me') >= 0),
    '首页：进入时应校验 /auth/me',
  );

  page.logout();
  await flush();
  await flush();

  check(
    state.requests.some((item) => item.url.indexOf('/api/v1/auth/logout') >= 0),
    '首页：退出应调用 /auth/logout',
  );
  equal(state.storage.size, 0, '首页：退出后应清理本地登录态');
  equal(
    state.navigations[state.navigations.length - 1],
    '/pages/login/login',
    '首页：退出后应回到登录页',
  );
}

const scenarios = [
  ['登录成功', runLoginSuccessScenario],
  ['401 刷新续传', runRefreshRetryScenario],
  ['刷新失败跳登录', runRefreshFailureScenario],
  ['退出清理', runLogoutScenario],
  ['并发刷新单飞', runConcurrentRefreshScenario],
  ['登录失败不刷新', runLoginNoRefreshScenario],
  ['页面守卫', runGuardScenario],
  ['注册回跳', runRegisterPageScenario],
  ['首页账号与退出', runHomeAccountScenario],
];

for (const [name, scenario] of scenarios) {
  await scenario();
  console.info(`[check-mini-auth] ${name}断言通过`);
}

state.allHeaders.forEach((header) => {
  check(!('X-User-Id' in header), '全链路：任何请求都不得携带 X-User-Id');
});

console.info(
  `[check-mini-auth] 校验通过：${scenarios.length} 个场景，${assertionCount} 项运行时断言通过`,
);
