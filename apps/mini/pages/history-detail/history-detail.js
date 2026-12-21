const api = require('../../utils/request');
const historyView = require('../../utils/history-view');
const trackView = require('../../utils/track-view');
const auth = require('../../utils/auth');

function bodyError(response) {
  return (response && response.data && response.data.error) || {};
}

Page({
  data: {
    loading: true,
    error: '',
    errorTitle: '',
    errorHint: '',
    errorMetaText: '',
    sessionId: '',
    detail: null,
    disclaimer: trackView.FINISH_DISCLAIMER,
  },

  onLoad(query) {
    if (!auth.guardPage()) {
      return;
    }
    const params = query || {};
    const sessionId = params.id ? decodeURIComponent(params.id) : '';
    if (!sessionId) {
      this.setData({
        loading: false,
        errorTitle: '缺少会话标识',
        error: '无法确定要展示的训练记录，请返回历史列表后重新进入。',
      });
      return;
    }
    this.setData({ sessionId: sessionId });
    return this.loadSession(sessionId);
  },

  /** 只读展示：详情接口不提供任何写入能力，端侧也不缓存响应明文 */
  loadSession(sessionId) {
    const page = this;
    this.setData({ loading: true, error: '', errorTitle: '', errorHint: '', errorMetaText: '' });

    return api
      .getTrainingSession(sessionId)
      .then(function (res) {
        if (res.statusCode === 200 && res.data && res.data.id) {
          const detail = historyView.formatHistoryDetail(res.data);
          page.setData({
            loading: false,
            detail: detail,
            disclaimer: detail.disclaimer,
          });
          return;
        }
        const body = bodyError(res);
        const guide = historyView.guideHistoryError(
          body.code || '',
          res && res.statusCode,
          'detail',
        );
        const metaParts = [];
        if (body.code) {
          metaParts.push('错误码 ' + body.code);
        }
        if (body.requestId) {
          metaParts.push('requestId ' + body.requestId);
        }
        page.setData({
          loading: false,
          detail: null,
          errorTitle: guide.title,
          error: body.message || guide.message,
          errorHint: guide.hint,
          errorMetaText: metaParts.join(' · '),
        });
      })
      .catch(function (error) {
        page.setData({
          loading: false,
          detail: null,
          errorTitle: '网络连接失败',
          error: '无法读取训练记录：' + (error.message || '网络异常'),
          errorHint: '请检查网络后重试；本地联调请确认 API 已启动。',
          errorMetaText: '错误码 NETWORK_ERROR',
        });
      });
  },

  onRetry() {
    if (!this.data.sessionId) {
      return this.goHistory();
    }
    return this.loadSession(this.data.sessionId);
  },

  goHistory() {
    wx.navigateBack({
      fail() {
        wx.redirectTo({ url: '/pages/history/history' });
      },
    });
  },

  goPlan() {
    wx.redirectTo({ url: '/pages/plan/plan' });
  },
});
