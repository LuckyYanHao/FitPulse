/**
 * 账号注销「数据危险区」组件（R-USER-002，闭环安全复评 B-06 的小程序缺口）。
 * 同一套二次确认与 `DELETE /api/v1/auth/me` 调用，挂在两个入口：
 * - 首页「当前账号」卡片旁（未建档用户也能自助注销）；
 * - 「我的画像」结果页的同意记录下方。
 * 成功（含 alreadyErased=true）后清本地登录态与缓存并 reLaunch 登录页；
 * 失败只在组件内给可读提示，端侧不清登录态，可重试。
 */
const api = require('../../utils/request');
const accountErasure = require('../../utils/account-erasure');

Component({
  data: {
    // 默认收起，避免误触；展开后需勾选 + 输入确认词才能提交
    open: false,
    acknowledged: false,
    phrase: '',
    canSubmit: false,
    busy: false,
    error: '',
    confirmPhrase: accountErasure.CONFIRM_PHRASE,
    scopeLabels: accountErasure.SCOPE_LABELS,
  },

  methods: {
    openPanel() {
      if (this.data.busy) {
        return;
      }
      this.setData({ open: true, error: '' });
    },

    closePanel() {
      if (this.data.busy) {
        return;
      }
      this.setData({
        open: false,
        acknowledged: false,
        phrase: '',
        canSubmit: false,
        error: '',
      });
    },

    /** 勾选「我已知晓不可恢复」；未勾选时即使确认词正确也不允许提交 */
    toggleAck() {
      if (this.data.busy) {
        return;
      }
      const acknowledged = !this.data.acknowledged;
      this.setData({
        acknowledged: acknowledged,
        error: '',
        canSubmit: accountErasure.canSubmit(acknowledged, this.data.phrase),
      });
    },

    onPhraseInput(e) {
      const phrase = (e.detail && e.detail.value) || '';
      this.setData({
        phrase: phrase,
        error: '',
        canSubmit: accountErasure.canSubmit(this.data.acknowledged, phrase),
      });
    },

    /**
     * 二次确认通过后调用 `DELETE /api/v1/auth/me`：
     * 首次注销（erased=true）与幂等重放（alreadyErased=true）都按成功收尾；
     * 401/429/网络失败只在组件内给可读提示，端侧不清登录态，便于用户重试。
     */
    submit() {
      const component = this;
      if (component.data.busy) {
        return;
      }
      if (!accountErasure.canSubmit(component.data.acknowledged, component.data.phrase)) {
        component.setData({
          error:
            '请先勾选「我已知晓」并逐字输入「' + accountErasure.CONFIRM_PHRASE + '」后再提交。',
        });
        return;
      }

      component.setData({ busy: true, error: '', canSubmit: false });

      api
        .eraseMyAccount()
        .then(function (res) {
          if (accountErasure.isErased(res)) {
            // 账号已不存在：清本地登录态与缓存并回登录页，不再保留页面数据
            accountErasure.finishErased();
            return;
          }
          component.setData({
            busy: false,
            error: accountErasure.describeFailure(res),
            canSubmit: accountErasure.canSubmit(component.data.acknowledged, component.data.phrase),
          });
        })
        .catch(function (error) {
          component.setData({
            busy: false,
            error: accountErasure.describeNetworkFailure(error),
            canSubmit: accountErasure.canSubmit(component.data.acknowledged, component.data.phrase),
          });
        });
    },
  },
});
