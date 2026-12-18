/**
 * 统一请求封装：后续接入登录态、重试、错误码映射时只改这里。
 * 说明：小程序端不直接持有任何密钥；接口鉴权走登录态（阶段 1 接入）。
 */
const DEFAULT_TIMEOUT = 5000;

function request(path, options) {
  const opts = options || {};
  const app = getApp();
  const baseUrl = (app && app.globalData && app.globalData.apiBaseUrl) || '';

  return new Promise(function (resolve, reject) {
    wx.request({
      url: baseUrl + path,
      method: opts.method || 'GET',
      data: opts.data,
      timeout: opts.timeout || DEFAULT_TIMEOUT,
      header: { 'content-type': 'application/json' },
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

module.exports = {
  request: request,
  getHealth: getHealth,
  getReadiness: getReadiness,
};
