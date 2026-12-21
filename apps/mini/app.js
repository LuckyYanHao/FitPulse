const auth = require('./utils/auth');

App({
  globalData: {
    appName: 'FitPulse',
    version: '0.1.0',
    // 本地联调：微信开发者工具需勾选「不校验合法域名」；真机联调须在 MP 后台配置 request 合法域名
    // 账号鉴权走 Bearer 令牌：本地 API 需以 AUTH_MODE=jwt 启动（header 模式不再被小程序使用）
    apiBaseUrl: 'http://localhost:3000',
  },

  onLaunch() {
    console.info('[FitPulse] 小程序启动，API 地址：', this.globalData.apiBaseUrl);
    // 启动即校验登录态：无 token 跳登录页，有 token 则后台用 /auth/me 确认
    auth.bootstrap();
  },
});
