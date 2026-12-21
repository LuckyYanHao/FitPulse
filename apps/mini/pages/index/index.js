const { getHealth, getMyProfile } = require('../../utils/request');
const auth = require('../../utils/auth');

Page({
  data: {
    loading: true,
    statusText: '检测中…',
    statusClass: 'pending',
    service: '—',
    version: '—',
    uptime: '—',
    checkedAt: '—',
    accountEmail: '',
    error: '',
  },

  onLoad() {
    if (!auth.guardPage()) {
      return;
    }
    this.syncAccount();
    this.checkHealth();
  },

  onShow() {
    this.syncAccount();
  },

  /** 首页展示当前账号邮箱（仅本地缓存的 id/email，不含健康数据） */
  syncAccount() {
    const user = auth.getCurrentUser();
    this.setData({ accountEmail: user ? user.email : '' });
  },

  /** 退出登录：服务端吊销 refresh token 后清理本地令牌，并回到登录页 */
  logout() {
    const page = this;
    wx.showModal({
      title: '退出登录',
      content: '退出后将清除本机登录态，需要重新输入邮箱和密码登录。',
      confirmText: '退出',
      confirmColor: '#b91c1c',
      success(modalRes) {
        if (!modalRes.confirm) {
          return;
        }
        wx.showLoading({ title: '正在退出…', mask: true });
        auth.logout().then(
          function () {
            page.finishLogout();
          },
          function () {
            page.finishLogout();
          },
        );
      },
    });
  },

  finishLogout() {
    wx.hideLoading();
    wx.showToast({ title: '已退出登录', icon: 'none' });
    wx.reLaunch({ url: auth.LOGIN_PAGE });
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

  goHistory() {
    wx.navigateTo({ url: '/pages/history/history' });
  },

  goProfile() {
    wx.navigateTo({ url: '/pages/profile/profile' });
  },

  /** 已建档则直接查看画像结果，未建档引导进入建档页 */
  openProfile() {
    wx.showLoading({ title: '读取画像…', mask: true });
    getMyProfile()
      .then(function (res) {
        wx.hideLoading();
        if (res.statusCode === 200 && res.data && res.data.id) {
          wx.navigateTo({
            url:
              '/pages/profile-result/profile-result?id=' +
              encodeURIComponent(res.data.id) +
              '&mode=edit',
          });
          return;
        }
        if (res.statusCode === 404) {
          wx.showModal({
            title: '尚未建档',
            content: '请先完成健康画像建档，再查看画像结果。',
            confirmText: '去建档',
            success(modalRes) {
              if (modalRes.confirm) {
                wx.navigateTo({ url: '/pages/profile/profile' });
              }
            },
          });
          return;
        }
        const error = (res.data && res.data.error) || {};
        if (res.statusCode === 401) {
          wx.showModal({
            title: '登录状态已失效',
            content: '请重新登录后再查看画像。',
            showCancel: false,
          });
          return;
        }
        wx.showToast({ title: error.message || '读取失败，请稍后重试', icon: 'none' });
      })
      .catch(function (error) {
        wx.hideLoading();
        wx.showToast({ title: '网络异常：' + error.message, icon: 'none' });
      });
  },
});
