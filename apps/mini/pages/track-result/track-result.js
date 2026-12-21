const api = require('../../utils/request');
const trackView = require('../../utils/track-view');
const auth = require('../../utils/auth');

Page({
  data: {
    loading: true,
    error: '',
    errorTitle: '',
    errorActions: [],
    sessionId: '',
    result: null,
    weekly: null,
    headline: '',
    headlineClass: 'ok',
    safetyTip: '',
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
        error: '无法确定要展示的训练记录。',
        errorActions: [{ key: 'plan', label: '返回计划页', kind: 'primary' }],
      });
      return;
    }
    this.setData({ sessionId: sessionId });
    this.loadAll(sessionId);
  },

  loadAll(sessionId) {
    const page = this;
    this.setData({ loading: true, error: '' });

    return Promise.all([api.getTrainingSession(sessionId), api.getWeeklyTrainingStats(4)])
      .then(function (results) {
        const sessionRes = results[0];
        const statsRes = results[1];

        if (!(sessionRes.statusCode === 200 && sessionRes.data)) {
          const body = (sessionRes.data && sessionRes.data.error) || {};
          page.setData({
            loading: false,
            errorTitle: '记录读取失败',
            error: body.message || '训练记录暂时不可用，请稍后重试。',
            errorActions: [{ key: 'retry', label: '重试', kind: 'primary' }],
          });
          return;
        }

        const session = sessionRes.data;
        const result = trackView.formatFinishResult(session);
        const weekly =
          statsRes.statusCode === 200 && statsRes.data
            ? trackView.formatWeeklyStats(statsRes.data)
            : null;

        let headline = '打卡成功';
        let headlineClass = 'ok';
        if (session.status === 'aborted' || session.effectiveLevel === 'L3') {
          headline = '本次训练已因不适终止';
          headlineClass = 'stop';
        } else if (!session.sessionCompleted) {
          headline = result.statusText;
          headlineClass = 'neutral';
        }

        let safetyTip = '';
        if (session.status === 'aborted' || session.effectiveLevel === 'L3') {
          safetyTip =
            '如症状持续、加重或出现胸痛、呼吸困难、晕厥，请立即就医；本记录不构成医疗诊断。';
        } else if (session.effectiveLevel === 'L2') {
          safetyTip = '本次训练后上报了不适，已记录安全事件。请留意身体反应，必要时咨询专业医生。';
        } else if (session.effectiveLevel === 'L1') {
          safetyTip = '本次训练中上报了轻度不适，已记录。建议降低负荷并延长休息。';
        }

        page.setData({
          loading: false,
          result: result,
          weekly: weekly,
          headline: headline,
          headlineClass: headlineClass,
          safetyTip: safetyTip,
          disclaimer: result.disclaimer,
        });
      })
      .catch(function (error) {
        page.setData({
          loading: false,
          errorTitle: '网络连接失败',
          error: '无法读取训练记录：' + (error.message || '网络异常'),
          errorActions: [{ key: 'retry', label: '重试', kind: 'primary' }],
        });
      });
  },

  onErrorAction(event) {
    const action = event.currentTarget.dataset.action;
    if (action === 'retry') {
      this.loadAll(this.data.sessionId);
      return;
    }
    wx.redirectTo({ url: '/pages/plan/plan' });
  },

  goPlan() {
    wx.redirectTo({ url: '/pages/plan/plan' });
  },

  goHome() {
    wx.reLaunch({ url: '/pages/index/index' });
  },
});
