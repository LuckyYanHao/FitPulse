/**
 * 账号注销端侧编排（R-USER-002，闭环安全复评 B-06 的小程序缺口）。
 * - 只处理确认词、可读错误文案与本地登录态清理，不缓存任何健康字段值；
 * - 二次确认：必须勾选「不可恢复」并逐字输入确认词，二者同时满足才允许提交；
 * - 成功（含 alreadyErased=true 的幂等回执）后清本地登录态与缓存并 reLaunch 登录页；
 * - 失败只返回可读提示，端侧不清理登录态，便于用户重试。
 */
const authStore = require('./auth-store');
const authNavigation = require('./auth-navigation');

/** 二次确认词：PIPL「便捷删除」要求删除动作明确、不可误触 */
const CONFIRM_PHRASE = '注销我的账号';

/** 仅清理本应用命名空间下的缓存键，避免误删微信侧数据 */
const STORAGE_PREFIX = 'fitpulse:';

/** 与 Web 端 AccountErasureCard 保持一致的删除范围文案，只描述范围不含任何字段值 */
const SCOPE_LABELS = [
  '账号与登录凭据',
  '健康画像',
  '风险标记',
  '训练计划',
  '训练会话与组记录',
  '安全事件',
];

function canSubmit(acknowledged, phrase) {
  return Boolean(acknowledged) && String(phrase || '').trim() === CONFIRM_PHRASE;
}

/**
 * 注销是否成功：契约 `DELETE /auth/me` 成功为 200，
 * 首次注销 `erased=true`，幂等重放 `erased=false` + `alreadyErased=true`，两者都算成功。
 */
function isErased(res) {
  if (!res || res.statusCode !== 200 || !res.data || typeof res.data !== 'object') {
    return false;
  }
  return res.data.erased === true || res.data.alreadyErased === true;
}

function serverError(res) {
  return (res && res.data && res.data.error) || {};
}

/** HTTP 失败的可读提示：区分 401 / 429 / 其它，明确告知「本次未删除任何数据」 */
function describeFailure(res) {
  const status = res ? res.statusCode : 0;
  const error = serverError(res);
  const requestId = error.requestId ? '（requestId: ' + error.requestId + '）' : '';

  if (status === 401) {
    return (
      '身份校验失败（401 ' +
      (error.code || 'UNAUTHENTICATED') +
      '）：' +
      (error.message || '登录状态已失效') +
      '。请重新登录后再试；本次未删除任何数据。'
    );
  }

  if (status === 429) {
    return (
      '操作过于频繁（429 ' +
      (error.code || 'RATE_LIMITED') +
      '）：' +
      (error.message || '请稍后再试') +
      '。本次未删除任何数据，可在配额恢复后重试。'
    );
  }

  return (
    '注销请求未完成（HTTP ' +
    status +
    '）：' +
    (error.message || '服务暂时不可用') +
    requestId +
    '。账号尚未注销，请稍后重试。'
  );
}

/** 网络/超时的可读提示：服务端幂等，重试不会重复删除 */
function describeNetworkFailure(error) {
  const detail = (error && error.message) || '网络请求失败';
  return (
    '网络连接失败，账号尚未注销：' +
    detail +
    '。请检查网络后重试；若此前已注销成功，服务端会返回同一幂等回执。'
  );
}

/** 清本地登录态与本应用缓存（令牌、账号展示信息及 fitpulse: 命名空间下的缓存） */
function clearCachedData() {
  authStore.clearSession();
  try {
    const info = wx.getStorageInfoSync();
    const keys = (info && info.keys) || [];
    keys.forEach(function (key) {
      if (typeof key === 'string' && key.indexOf(STORAGE_PREFIX) === 0) {
        try {
          wx.removeStorageSync(key);
        } catch (error) {
          // 单键删除失败不阻断：令牌与账号信息已在 clearSession 中移除
        }
      }
    });
  } catch (error) {
    // storage 不可用时忽略：内存中的调用方仍按未登录处理
  }
}

/** 注销成功收尾：清登录态与缓存 → 重置跳转闸门 → reLaunch 登录页 */
function finishErased() {
  clearCachedData();
  authNavigation.resetRedirectGuard();
  wx.reLaunch({ url: authNavigation.LOGIN_PAGE });
}

module.exports = {
  CONFIRM_PHRASE: CONFIRM_PHRASE,
  SCOPE_LABELS: SCOPE_LABELS,
  canSubmit: canSubmit,
  isErased: isErased,
  describeFailure: describeFailure,
  describeNetworkFailure: describeNetworkFailure,
  clearCachedData: clearCachedData,
  finishErased: finishErased,
};
