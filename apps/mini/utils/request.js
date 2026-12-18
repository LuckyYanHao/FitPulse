/**
 * 统一请求封装：后续接入登录态、重试、错误码映射时只改这里。
 * 说明：小程序端不直接持有任何密钥；接口鉴权走登录态（阶段 1 接入）。
 *
 * 契约：docs/tech/R-PROFILE-001-profile-api.openapi.yaml
 * - 身份：请求头 X-User-Id（UUID）。当前为过渡方案（ADR-001 D4），
 *   小程序侧暂时生成并持久化一个设备级 UUID，待 R-USER-001 接入微信登录后替换。
 * - 追踪：请求头 X-Request-Id（1-64 位 [A-Za-z0-9._:-]），服务端回显。
 * - 健康数据禁止缓存，页面侧不持久化接口响应明文。
 */
const DEFAULT_TIMEOUT = 5000;

const USER_ID_STORAGE_KEY = 'fitpulse:user-id';

/** 生成 UUID v4（仅用于开发态过渡身份，不含任何用户信息） */
function createUserId() {
  const template = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx';
  return template.replace(/[xy]/g, function (char) {
    const random = (Math.random() * 16) | 0;
    const value = char === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

/** 设备级过渡身份：持久化在本地缓存，多次进入保持一致 */
function getUserId() {
  let userId = '';
  try {
    userId = wx.getStorageSync(USER_ID_STORAGE_KEY) || '';
  } catch (error) {
    userId = '';
  }
  if (!userId) {
    userId = createUserId();
    try {
      wx.setStorageSync(USER_ID_STORAGE_KEY, userId);
    } catch (error) {
      // 缓存不可用时退化为会话级身份，仅影响开发联调
    }
  }
  return userId;
}

/** 调用方追踪 ID：便于与服务端 X-Request-Id、审计日志对齐 */
function createRequestId() {
  return 'mini-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function buildHeaders(extraHeaders) {
  const headers = {
    'content-type': 'application/json',
    'X-User-Id': getUserId(),
    'X-Request-Id': createRequestId(),
  };
  const extra = extraHeaders || {};
  Object.keys(extra).forEach(function (key) {
    headers[key] = extra[key];
  });
  return headers;
}

function request(path, options) {
  const opts = options || {};
  let app = null;
  try {
    app = getApp();
  } catch (error) {
    app = null;
  }
  const baseUrl = (app && app.globalData && app.globalData.apiBaseUrl) || '';

  return new Promise(function (resolve, reject) {
    wx.request({
      url: baseUrl + path,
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

module.exports = {
  request: request,
  getHealth: getHealth,
  getReadiness: getReadiness,
  getUserId: getUserId,
  createProfile: createProfile,
  getMyProfile: getMyProfile,
  getProfileById: getProfileById,
  updateProfile: updateProfile,
  generatePlan: generatePlan,
  getCurrentPlan: getCurrentPlan,
  getPlanById: getPlanById,
};
