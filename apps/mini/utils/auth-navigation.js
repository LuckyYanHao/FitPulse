/**
 * 登录态相关导航（R-USER-001）。
 * 不依赖请求层，供 request.js 与 auth.js 共用，避免循环依赖。
 * 跳转目标只允许小程序内部页面路径，防止被外部参数构造成任意地址。
 */
const LOGIN_PAGE = '/pages/login/login';
const HOME_PAGE = '/pages/index/index';
const LOGIN_ROUTE = 'pages/login/login';

let redirecting = false;

function isOnLoginPage() {
  if (typeof getCurrentPages !== 'function') {
    return false;
  }
  const pages = getCurrentPages() || [];
  const current = pages[pages.length - 1];
  return Boolean(current && current.route === LOGIN_ROUTE);
}

/** 当前页面完整路径（含查询参数），用于登录后回原页面 */
function buildCurrentTarget() {
  if (typeof getCurrentPages !== 'function') {
    return '';
  }
  const pages = getCurrentPages() || [];
  const current = pages[pages.length - 1];
  if (!current || !current.route) {
    return '';
  }
  const options = current.options || {};
  const parts = [];
  Object.keys(options).forEach(function (key) {
    const value = options[key];
    if (value === undefined || value === null || value === '') {
      return;
    }
    parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)));
  });
  return '/' + current.route + (parts.length > 0 ? '?' + parts.join('&') : '');
}

function isValidRedirect(target) {
  return (
    typeof target === 'string' &&
    target.indexOf('/pages/') === 0 &&
    target.indexOf('..') < 0 &&
    target.indexOf(LOGIN_PAGE) !== 0
  );
}

/**
 * 跳登录页：同一时刻只跳一次，避免并发 401 造成重复 reLaunch；
 * redirect 参数为原页面路径，登录成功后回跳。
 */
function redirectToLogin(options) {
  if (redirecting || isOnLoginPage()) {
    return false;
  }
  redirecting = true;
  const target = options && options.redirect ? options.redirect : buildCurrentTarget();
  const query = isValidRedirect(target) ? '?redirect=' + encodeURIComponent(target) : '';
  wx.reLaunch({ url: LOGIN_PAGE + query });
  return true;
}

/** 登录成功后重置单次跳转闸门，保证后续会话过期仍能再次跳登录 */
function resetRedirectGuard() {
  redirecting = false;
}

module.exports = {
  LOGIN_PAGE: LOGIN_PAGE,
  HOME_PAGE: HOME_PAGE,
  LOGIN_ROUTE: LOGIN_ROUTE,
  buildCurrentTarget: buildCurrentTarget,
  isValidRedirect: isValidRedirect,
  redirectToLogin: redirectToLogin,
  resetRedirectGuard: resetRedirectGuard,
};
