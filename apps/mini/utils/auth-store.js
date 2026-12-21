/**
 * 登录态本地存储（R-USER-001）。
 * - 只保存令牌与最小账号展示信息（id/email），不保存任何健康数据；
 * - 令牌不写日志、不拼接到提示文案；
 * - 小程序 storage 受 AppID 沙箱隔离；清除登录态时四个键一并移除。
 */
const ACCESS_TOKEN_KEY = 'fitpulse:auth:access-token';
const REFRESH_TOKEN_KEY = 'fitpulse:auth:refresh-token';
const USER_KEY = 'fitpulse:auth:user';

function read(key) {
  try {
    return wx.getStorageSync(key) || null;
  } catch (error) {
    return null;
  }
}

function write(key, value) {
  try {
    wx.setStorageSync(key, value);
    return true;
  } catch (error) {
    return false;
  }
}

function remove(key) {
  try {
    wx.removeStorageSync(key);
  } catch (error) {
    // 缓存不可用时忽略：内存中的调用方仍会按未登录处理
  }
}

function getAccessToken() {
  const token = read(ACCESS_TOKEN_KEY);
  return typeof token === 'string' ? token : '';
}

function getRefreshToken() {
  const token = read(REFRESH_TOKEN_KEY);
  return typeof token === 'string' ? token : '';
}

function getStoredUser() {
  const user = read(USER_KEY);
  if (!user || typeof user !== 'object' || !user.email) {
    return null;
  }
  return { id: user.id || '', email: user.email };
}

/** 只有拿到 refresh token 才能续期；access token 单独存在也视为可尝试校验 */
function hasSession() {
  return Boolean(getAccessToken() || getRefreshToken());
}

/** 保存令牌对（登录/注册/刷新响应中的 tokens 或 TokenBundle） */
function saveTokens(tokens) {
  if (!tokens || !tokens.accessToken || !tokens.refreshToken) {
    return false;
  }
  const accessSaved = write(ACCESS_TOKEN_KEY, tokens.accessToken);
  const refreshSaved = write(REFRESH_TOKEN_KEY, tokens.refreshToken);
  return accessSaved && refreshSaved;
}

function saveUser(user) {
  if (!user || !user.email) {
    return false;
  }
  return write(USER_KEY, { id: user.id || '', email: user.email });
}

/** 登录/注册响应：{ user, tokens } */
function saveSession(session) {
  if (!session || !session.tokens) {
    return false;
  }
  const saved = saveTokens(session.tokens);
  if (saved) {
    saveUser(session.user);
  }
  return saved;
}

function clearSession() {
  remove(ACCESS_TOKEN_KEY);
  remove(REFRESH_TOKEN_KEY);
  remove(USER_KEY);
}

module.exports = {
  getAccessToken: getAccessToken,
  getRefreshToken: getRefreshToken,
  getStoredUser: getStoredUser,
  hasSession: hasSession,
  saveTokens: saveTokens,
  saveUser: saveUser,
  saveSession: saveSession,
  clearSession: clearSession,
};
