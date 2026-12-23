/**
 * 统一请求封装（R-USER-001 登录态接入）。
 * 说明：小程序端不直接持有任何密钥；接口鉴权走服务端签发的访问令牌。
 *
 * 契约：docs/tech/R-PROFILE-001-profile-api.openapi.yaml、README 6.4 账号与会话
 * - 身份：请求头 `Authorization: Bearer <accessToken>`；开发态不再使用 X-User-Id。
 * - 401：登录/注册/刷新/登出以外的请求先单飞刷新 refresh token，
 *   成功后续传一次原请求；刷新失败清理本地令牌并跳登录页。
 * - 追踪：请求头 X-Request-Id（1-64 位 [A-Za-z0-9._:-]），服务端回显。
 * - 健康数据禁止缓存，页面侧不持久化接口响应明文；令牌不写日志。
 */
const authStore = require('./auth-store');
const authNavigation = require('./auth-navigation');

const DEFAULT_TIMEOUT = 5000;
const REFRESH_PATH = '/api/v1/auth/refresh';

/** 这些路径的 401 代表凭据本身无效，不能再用 refresh token 续期，避免死循环 */
const AUTH_PATHS_WITHOUT_REFRESH = [
  '/api/v1/auth/login',
  '/api/v1/auth/register',
  REFRESH_PATH,
  '/api/v1/auth/logout',
];

/** 同一时刻只允许一次刷新请求（单飞），其余 401 共享其结果 */
let refreshInFlight = null;

/** 调用方追踪 ID：便于与服务端 X-Request-Id、审计日志对齐 */
function createRequestId() {
  return 'mini-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function buildHeaders(extraHeaders) {
  const headers = {
    'content-type': 'application/json',
    'X-Request-Id': createRequestId(),
  };
  const accessToken = authStore.getAccessToken();
  if (accessToken) {
    headers.Authorization = 'Bearer ' + accessToken;
  }
  const extra = extraHeaders || {};
  Object.keys(extra).forEach(function (key) {
    headers[key] = extra[key];
  });
  return headers;
}

function resolveBaseUrl() {
  let app = null;
  try {
    app = getApp();
  } catch (error) {
    app = null;
  }
  return (app && app.globalData && app.globalData.apiBaseUrl) || '';
}

/** 裸请求：不做 401 拦截，供刷新令牌与正式请求共用 */
function send(path, options) {
  const opts = options || {};
  return new Promise(function (resolve, reject) {
    wx.request({
      url: resolveBaseUrl() + path,
      method: opts.method || 'GET',
      data: opts.data,
      timeout: opts.timeout || DEFAULT_TIMEOUT,
      header: buildHeaders(opts.headers),
      success: function (res) {
        resolve({ statusCode: res.statusCode, data: res.data });
      },
      fail: function (error) {
        reject(new Error((error && error.errMsg) || '网络请求失败'));
      },
    });
  });
}

function shouldSkipRefresh(path) {
  return AUTH_PATHS_WITHOUT_REFRESH.indexOf(path) >= 0;
}

/** 登录态终态失效：清令牌 + 跳登录页，并给出可识别的错误供页面静默处理 */
function authenticationExpired() {
  authStore.clearSession();
  authNavigation.redirectToLogin();
  const error = new Error('登录状态已失效，请重新登录');
  error.isAuthError = true;
  error.statusCode = 401;
  return error;
}

function performRefresh() {
  const refreshToken = authStore.getRefreshToken();
  if (!refreshToken) {
    return Promise.reject(authenticationExpired());
  }
  return send(REFRESH_PATH, {
    method: 'POST',
    data: { refreshToken: refreshToken },
    timeout: 8000,
  }).then(
    function (res) {
      if (res.statusCode === 200 && res.data && res.data.accessToken && res.data.refreshToken) {
        authStore.saveTokens(res.data);
        return res.data;
      }
      throw authenticationExpired();
    },
    function () {
      // 刷新阶段网络失败同样按登录态失效处理，避免停留在一半失效的状态
      throw authenticationExpired();
    },
  );
}

/** 单飞刷新：并发 401 只发一次 /auth/refresh */
function refreshSession() {
  if (!refreshInFlight) {
    refreshInFlight = performRefresh().then(
      function (tokens) {
        refreshInFlight = null;
        return tokens;
      },
      function (error) {
        refreshInFlight = null;
        throw error;
      },
    );
  }
  return refreshInFlight;
}

function request(path, options) {
  return send(path, options).then(function (res) {
    if (res.statusCode !== 401 || shouldSkipRefresh(path)) {
      return res;
    }
    return refreshSession().then(function () {
      // 续传一次；若再次 401 直接交给调用方，避免无限重试
      return send(path, options);
    });
  });
}

/* ------------------------------ 账号与会话 ------------------------------ */

function login(email, password) {
  return request('/api/v1/auth/login', {
    method: 'POST',
    data: { email: email, password: password },
    timeout: 8000,
  });
}

function register(email, password) {
  return request('/api/v1/auth/register', {
    method: 'POST',
    data: { email: email, password: password },
    timeout: 8000,
  });
}

/** 登出仅凭 refresh token，幂等；access token 过期时仍可调用 */
function logout(refreshToken) {
  return request('/api/v1/auth/logout', {
    method: 'POST',
    data: { refreshToken: refreshToken },
    timeout: 8000,
  });
}

/** 当前账号；401 由请求层统一刷新/跳登录 */
function getMe() {
  return request('/api/v1/auth/me');
}

/**
 * 注销账号（R-USER-002，安全复评 B-06）：级联删除画像/计划/训练记录并吊销令牌。
 * 契约：`DELETE /api/v1/auth/me` 返回 `AccountErasureReceipt`；重复调用仍为 200，
 * 且 `erased=false`、`alreadyErased=true`，端侧同样按成功处理。
 * 级联删除比普通查询慢，超时放宽到 15s；401 仍走请求层单飞刷新后续传一次。
 */
function eraseMyAccount() {
  return request('/api/v1/auth/me', { method: 'DELETE', timeout: 15000 });
}

function getHealth() {
  return request('/api/v1/health');
}

function getReadiness() {
  return request('/api/v1/health/ready');
}

function createProfile(payload) {
  return request('/api/v1/profiles', { method: 'POST', data: payload, timeout: 8000 });
}

function getMyProfile() {
  return request('/api/v1/profiles/me');
}

function getProfileById(profileId) {
  return request('/api/v1/profiles/' + encodeURIComponent(profileId));
}

function updateProfile(profileId, payload) {
  return request('/api/v1/profiles/' + encodeURIComponent(profileId), {
    method: 'PATCH',
    data: payload,
    timeout: 8000,
  });
}

/**
 * 生成训练计划（R-PLAN-001）。
 * 契约要求请求体只含 profileVersion；健康、风险、同意字段由服务端读取画像。
 * 计划生成 P95 < 5 秒，超时留出服务端重试与序列化余量。
 */
function generatePlan(profileVersion, idempotencyKey) {
  const headers = {};
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  return request('/api/v1/plans', {
    method: 'POST',
    data: { profileVersion: profileVersion },
    headers: headers,
    timeout: 10000,
  });
}

/** 读取当前 active 计划；无计划返回 404 NOT_FOUND，规则版本不一致返回 409 RULESET_CHANGED */
function getCurrentPlan() {
  return request('/api/v1/plans/current');
}

/** 按 ID 读取本人计划（历史 superseded 计划可读，过期时 executable=false） */
function getPlanById(planId) {
  return request('/api/v1/plans/' + encodeURIComponent(planId));
}

/**
 * 训练执行与记录（R-TRACK-001，契约 2.1.0）。
 * - 开始/结束带 Idempotency-Key；组记录与不适上报不带。
 * - 训练记录属健康数据：响应禁止缓存，页面侧不持久化明文。
 */
function startTrainingSession(payload, idempotencyKey) {
  const headers = {};
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  return request('/api/v1/training-sessions', {
    method: 'POST',
    data: payload,
    headers: headers,
    timeout: 8000,
  });
}

/** 当前进行中的会话；无则 404（用于跨端续训与断点恢复） */
function getCurrentTrainingSession() {
  return request('/api/v1/training-sessions/current');
}

/**
 * 训练历史列表（契约 2.2.0，keyset 游标分页）。
 * - `cursor` 只使用上一页返回的 `nextCursor`，端侧不自造、不用 offset；
 * - `from` 含、`to` 不含，均为 ISO 8601；`status` 仅允许已结束状态；
 * - 列表为摘要（不含疼痛/症状明细），详情复用 getTrainingSession。
 */
function getTrainingHistory(params) {
  const query = params || {};
  const parts = [];
  if (query.cursor) {
    parts.push('cursor=' + encodeURIComponent(query.cursor));
  }
  if (typeof query.limit === 'number') {
    parts.push('limit=' + query.limit);
  }
  if (query.from) {
    parts.push('from=' + encodeURIComponent(query.from));
  }
  if (query.to) {
    parts.push('to=' + encodeURIComponent(query.to));
  }
  if (query.status) {
    parts.push('status=' + encodeURIComponent(query.status));
  }
  return request(
    '/api/v1/training-sessions/history' + (parts.length > 0 ? '?' + parts.join('&') : ''),
  );
}

/** 会话详情（含组记录与安全事件，owner 校验失败统一 404） */
function getTrainingSession(sessionId) {
  return request('/api/v1/training-sessions/' + encodeURIComponent(sessionId));
}

function recordTrainingSet(sessionId, payload) {
  return request('/api/v1/training-sessions/' + encodeURIComponent(sessionId) + '/sets', {
    method: 'POST',
    data: payload,
  });
}

function submitTrainingFeedback(sessionId, payload) {
  return request('/api/v1/training-sessions/' + encodeURIComponent(sessionId) + '/feedback', {
    method: 'POST',
    data: payload,
  });
}

function finishTrainingSession(sessionId, payload, idempotencyKey) {
  return request('/api/v1/training-sessions/' + encodeURIComponent(sessionId) + '/finish', {
    method: 'POST',
    data: payload,
    headers: { 'Idempotency-Key': idempotencyKey },
    timeout: 8000,
  });
}

/** 周训练统计（服务端按 Asia/Shanghai 自然周计算，端侧不做周切分） */
function getWeeklyTrainingStats(weeks) {
  const query = typeof weeks === 'number' ? '?weeks=' + weeks : '';
  return request('/api/v1/training-stats/weekly' + query);
}

module.exports = {
  request: request,
  login: login,
  register: register,
  logout: logout,
  getMe: getMe,
  eraseMyAccount: eraseMyAccount,
  getHealth: getHealth,
  getReadiness: getReadiness,
  createProfile: createProfile,
  getMyProfile: getMyProfile,
  getProfileById: getProfileById,
  updateProfile: updateProfile,
  generatePlan: generatePlan,
  getCurrentPlan: getCurrentPlan,
  getPlanById: getPlanById,
  startTrainingSession: startTrainingSession,
  getCurrentTrainingSession: getCurrentTrainingSession,
  getTrainingHistory: getTrainingHistory,
  getTrainingSession: getTrainingSession,
  recordTrainingSet: recordTrainingSet,
  submitTrainingFeedback: submitTrainingFeedback,
  finishTrainingSession: finishTrainingSession,
  getWeeklyTrainingStats: getWeeklyTrainingStats,
};
