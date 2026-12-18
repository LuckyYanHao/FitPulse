App({
  globalData: {
    appName: 'FitPulse',
    version: '0.1.0',
    // 本地联调：微信开发者工具需勾选「不校验合法域名」；真机联调须在 MP 后台配置 request 合法域名
    apiBaseUrl: 'http://localhost:3000',
  },

  onLaunch() {
    console.info('[FitPulse] 小程序骨架启动，API 地址：', this.globalData.apiBaseUrl);
  },
});
