const { getHealth } = require('../../utils/request');

Page({
  data: {
    loading: true,
    statusText: '检测中…',
    statusClass: 'pending',
    service: '—',
    version: '—',
    uptime: '—',
    checkedAt: '—',
    error: '',
  },

  onLoad() {
    this.checkHealth();
  },

  onPullDownRefresh() {
    this.checkHealth().then(function () {
      wx.stopPullDownRefresh();
    });
  },

  checkHealth() {
    const page = this;
    page.setData({ loading: true, error: '' });

    return getHealth()
      .then(function (res) {
        const body = res.data || {};
        page.setData({
          loading: false,
          statusText:
            res.statusCode === 200 ? '服务运行正常' : '服务异常（HTTP ' + res.statusCode + '）',
          statusClass: res.statusCode === 200 ? 'ok' : 'bad',
          service: body.service || '—',
          version: body.version || '—',
          uptime: typeof body.uptimeSeconds === 'number' ? body.uptimeSeconds + ' 秒' : '—',
          checkedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        });
      })
      .catch(function (error) {
        page.setData({
          loading: false,
          statusText: '无法连接 API',
          statusClass: 'bad',
          error: error.message + '（请确认 API 已启动，且开发者工具已关闭合法域名校验）',
        });
      });
  },

  goPlan() {
    wx.navigateTo({ url: '/pages/plan/plan' });
  },
});
