/**
 * 登录态编排（R-USER-001）：登录/注册/登出、启动与页面进入校验。
 * 端侧只做令牌存取与跳转，账号与密码规则全部以服务端校验结果为准。
 */
const api = require('./request');
const authStore = require('./auth-store');
const authNavigation = require('./auth-navigation');

function getCurrentUser() {
  return authStore.getStoredUser();
}

/** 登录：成功响应 { user, tokens } 落本地；失败保留响应交给页面按错误码展示 */
function login(email, password) {
  return api.login(email, password).then(function (res) {
    if (res.statusCode === 200 && res.data && res.data.tokens) {
      authStore.saveSession(res.data);
      authNavigation.resetRedirectGuard();
    }
    return res;
  });
}

function register(email, password) {
  return api.register(email, password).then(function (res) {
    if (res.statusCode === 201 && res.data && res.data.tokens) {
      authStore.saveSession(res.data);
      authNavigation.resetRedirectGuard();
    }
    return res;
  });
}

/**
 * 退出登录：调用 /auth/logout 吊销 refresh token，随后无条件清理本地令牌；
 * 网络失败同样清理，避免本机残留可用的登录态。
 */
function logout() {
  const refreshToken = authStore.getRefreshToken();
  if (!refreshToken) {
    authStore.clearSession();
    return Promise.resolve({ statusCode: 204, skipped: true });
  }
  return api.logout(refreshToken).then(
    function (res) {
      authStore.clearSession();
      return res;
    },
    function (error) {
      authStore.clearSession();
      throw error;
    },
  );
}

/**
 * 页面进入校验：无令牌直接跳登录并返回 false（调用方应停止后续请求）；
 * 有令牌时后台调用 /auth/me 校验，401 由请求层刷新或清理令牌并跳登录。
 */
function guardPage() {
  if (!authStore.hasSession()) {
    authNavigation.redirectToLogin();
    return false;
  }
  authNavigation.resetRedirectGuard();
  api
    .getMe()
    .then(function (res) {
      if (res.statusCode === 200 && res.data) {
        authStore.saveUser(res.data);
      }
    })
    .catch(function () {
      // 网络异常保持本地登录态；401 已由 request.js 统一处理
    });
  return true;
}

/** 应用启动校验：无令牌跳登录；有令牌则后台校验 /auth/me（网络异常不强制退出） */
function bootstrap() {
  if (!authStore.hasSession()) {
    authNavigation.redirectToLogin();
    return Promise.resolve(false);
  }
  authNavigation.resetRedirectGuard();
  return api
    .getMe()
    .then(function (res) {
      if (res.statusCode === 200 && res.data) {
        authStore.saveUser(res.data);
        return true;
      }
      return false;
    })
    .catch(function () {
      return false;
    });
}

module.exports = {
  LOGIN_PAGE: authNavigation.LOGIN_PAGE,
  HOME_PAGE: authNavigation.HOME_PAGE,
  isValidRedirect: authNavigation.isValidRedirect,
  getCurrentUser: getCurrentUser,
  login: login,
  register: register,
  logout: logout,
  guardPage: guardPage,
  bootstrap: bootstrap,
};
