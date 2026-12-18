const api = require('../../utils/request');
const planView = require('../../utils/plan-view');

/** 生成超过该时长时给出「可稍后查看」提示（PRD 11.3） */
const SLOW_HINT_DELAY = 8000;

const HOME_ACTION = { key: 'home', label: '返回首页', kind: 'ghost' };

function createIdempotencyKey() {
  return 'mini-plan-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

function bodyError(response) {
  return (response && response.data && response.data.error) || {};
}

function buildErrorMeta(statusCode, code, requestId) {
  const parts = [];
  if (statusCode) {
    parts.push('HTTP ' + statusCode);
  }
  if (code) {
    parts.push('错误码 ' + code);
  }
  if (requestId) {
    parts.push('requestId ' + requestId);
  }
  return parts.join(' · ');
}

/**
 * 错误码 → 端侧操作路径。
 * 展示文案以服务端 error.message 为准；本表只补充标题与可执行动作，不改写服务端文案。
 */
function buildErrorGuide(code, context) {
  const retry =
    context === 'generate'
      ? { key: 'retry-generate', label: '重试生成', kind: 'primary' }
      : { key: 'retry-load', label: '重新读取', kind: 'primary' };
  const viewProfile = { key: 'view-profile', label: '查看我的画像', kind: 'primary' };
  const regenerate = { key: 'regenerate', label: '按最新画像重新生成', kind: 'primary' };
  const createProfile = { key: 'create-profile', label: '去完成建档', kind: 'primary' };

  switch (code) {
    case 'PROFILE_CHANGED':
      return {
        title: '画像已更新',
        fallbackMessage: '画像已更新，请重新生成训练计划。',
        hint: '重新生成会读取最新画像版本，并替换当前计划。',
        actions: [regenerate, HOME_ACTION],
      };
    case 'RULESET_CHANGED':
      return {
        title: '安全规则已更新',
        fallbackMessage: '安全规则已更新，请重新生成计划。',
        hint: '旧计划已按最新规则停用，需要重新生成后才能继续查看。',
        actions: [regenerate, HOME_ACTION],
      };
    case 'RISK_BLOCKED':
      return {
        title: '暂不生成训练计划',
        fallbackMessage: '当前情况暂不支持生成训练计划，请咨询医生并更新画像后重试。',
        hint: '该限制由服务端安全规则产生，端侧无法解除；请先获得医生许可并更新画像。',
        actions: [viewProfile, HOME_ACTION],
      };
    case 'PLAN_GENERATION_UNAVAILABLE':
      return {
        title: '计划生成暂时不可用',
        fallbackMessage: '计划生成暂时不可用，请稍后重试。',
        hint: '服务端不会返回未通过安全校验的计划；请稍后重试。',
        actions: [retry, HOME_ACTION],
      };
    case 'GENERATION_IN_PROGRESS':
      return {
        title: '计划正在生成中',
        fallbackMessage: '计划正在生成中，请稍候。',
        hint: '同一时间只允许生成一份计划，请稍后重试。',
        actions: [{ key: 'retry-generate', label: '稍后重试', kind: 'primary' }, HOME_ACTION],
      };
    case 'RISK_EVALUATION_MISSING':
      return {
        title: '安全校验未完成',
        fallbackMessage: '安全校验未完成，请稍后重试。',
        hint: '服务端风险校验尚未就绪；请稍后重试。',
        actions: [{ key: 'retry-generate', label: '重试生成', kind: 'primary' }, HOME_ACTION],
      };
    case 'PROFILE_NOT_FOUND':
      return {
        title: '尚未完成健康画像',
        fallbackMessage: '未找到可访问的健康画像，请先完成建档。',
        hint: '请先完成健康画像建档，再生成训练计划。',
        actions: [createProfile, HOME_ACTION],
      };
    case 'PROFILE_INCOMPLETE':
      return {
        title: '画像信息不完整',
        fallbackMessage: '画像信息不完整，请补全后再生成。',
        hint: '请补全训练目标、运动基础、频次与单次时长后重试。',
        actions: [viewProfile, HOME_ACTION],
      };
    case 'PROFILE_INACTIVE':
      return {
        title: '画像不可用',
        fallbackMessage: '当前画像不可用，请重新建档。',
        hint: '当前画像已不可用，请重新建档后再试。',
        actions: [viewProfile, HOME_ACTION],
      };
    case 'CONSENT_REQUIRED':
      return {
        title: '需要健康数据授权',
        fallbackMessage: '需先完成健康数据授权。',
        hint: '请先完成个人信息与健康数据授权。',
        actions: [viewProfile, HOME_ACTION],
      };
    case 'GUARDIAN_CONSENT_REQUIRED':
      return {
        title: '需要监护人同意',
        fallbackMessage: '未满 18 周岁需监护人同意。',
        hint: '请先补全监护人同意，再生成训练计划。',
        actions: [viewProfile, HOME_ACTION],
      };
    case 'AGE_NOT_SUPPORTED':
      return {
        title: '当前年龄暂不支持',
        fallbackMessage: '当前年龄暂不支持生成训练计划。',
        hint: '当前年龄不在支持范围内，请联系客服。',
        actions: [HOME_ACTION],
      };
    case 'NOT_FOUND':
      return {
        title: '未找到训练计划',
        fallbackMessage: '未找到可访问的训练计划。',
        hint: '计划可能已被新版本替代，可重新读取当前计划。',
        actions: [{ key: 'read-current', label: '读取当前计划', kind: 'primary' }, HOME_ACTION],
      };
    case 'UNAUTHENTICATED':
      return {
        title: '身份校验失败',
        fallbackMessage: '缺少有效的身份信息。',
        hint: '请确认登录态或本地联调身份配置后重试。',
        actions: [HOME_ACTION],
      };
    case 'VALIDATION_ERROR':
      return {
        title: '请求参数有误',
        fallbackMessage: '请求参数有误，请重试。',
        hint: '请求参数校验未通过，请重试；若持续失败请联系客服。',
        actions: [retry, HOME_ACTION],
      };
    case 'INTERNAL_ERROR':
      return {
        title: '服务暂时不可用',
        fallbackMessage: '服务暂时不可用，请稍后重试。',
        hint: '服务端出现未预期异常，请稍后重试。',
        actions: [retry, HOME_ACTION],
      };
    default:
      return {
        title: context === 'generate' ? '计划生成失败' : '计划读取失败',
        fallbackMessage: '计划服务暂时不可用，请稍后重试。',
        hint: '请稍后重试；若持续失败请联系客服。',
        actions: [retry, HOME_ACTION],
      };
  }
}

Page({
  data: {
    status: 'loading',
    loading: true,
    generating: false,
    slowHint: false,
    plan: null,
    restrictions: [],
    explanations: [],
    explanationsExpanded: false,
    showMoreExplanations: false,
    explanationToggleText: '',
    weekTabs: [],
    activeWeekIndex: 0,
    activeWeek: null,
    disclaimer: planView.DEFAULT_DISCLAIMER,
    intensityNote: planView.INTENSITY_NOTE,
    errorTitle: '',
    errorMessage: '',
    errorHint: '',
    errorMetaText: '',
    errorCode: '',
    errorActions: [],
  },

  onLoad(query) {
    const params = query || {};
    this.autoGenerate = params.autoGenerate === '1';
    this.activePlan = null;
    this.idempotencyKey = null;

    if (params.planId) {
      this.loadPlanById(decodeURIComponent(params.planId));
      return;
    }
    this.loadCurrentPlan({ allowAutoGenerate: true });
  },

  onUnload() {
    this.clearSlowTimer();
  },

  onPullDownRefresh() {
    const page = this;
    const finish = function () {
      wx.stopPullDownRefresh();
    };
    this.loadCurrentPlan().then(finish, finish);
  },

  clearSlowTimer() {
    if (this.slowTimer) {
      clearTimeout(this.slowTimer);
      this.slowTimer = null;
    }
  },

  startSlowTimer() {
    const page = this;
    this.clearSlowTimer();
    this.slowTimer = setTimeout(function () {
      page.slowTimer = null;
      if (page.data.status === 'generating') {
        page.setData({ slowHint: true });
      }
    }, SLOW_HINT_DELAY);
  },

  ensureIdempotencyKey() {
    if (!this.idempotencyKey) {
      this.idempotencyKey = createIdempotencyKey();
    }
    return this.idempotencyKey;
  },

  loadCurrentPlan(options) {
    const page = this;
    this.setData({
      status: 'loading',
      loading: true,
      generating: false,
      slowHint: false,
      errorCode: '',
      errorActions: [],
    });

    return api
      .getCurrentPlan()
      .then(function (res) {
        if (res.statusCode === 200 && res.data && res.data.id) {
          page.applyPlan(res.data);
          return;
        }
        if (res.statusCode === 404) {
          const code = bodyError(res).code;
          if (code === 'PROFILE_NOT_FOUND') {
            page.showError(res, 'load');
            return;
          }
          if (options && options.allowAutoGenerate && page.autoGenerate) {
            page.autoGenerate = false;
            page.runGenerate();
            return;
          }
          page.showEmpty();
          return;
        }
        page.showError(res, 'load');
      })
      .catch(function (error) {
        page.showNetworkError(error, 'load');
      });
  },

  loadPlanById(planId) {
    const page = this;
    this.setData({
      status: 'loading',
      loading: true,
      generating: false,
      slowHint: false,
      errorCode: '',
      errorActions: [],
    });

    return api
      .getPlanById(planId)
      .then(function (res) {
        if (res.statusCode === 200 && res.data && res.data.id) {
          page.applyPlan(res.data);
          return;
        }
        page.showError(res, 'load');
      })
      .catch(function (error) {
        page.showNetworkError(error, 'load');
      });
  },

  generatePlan() {
    return this.runGenerate(false);
  },

  regeneratePlan() {
    this.idempotencyKey = null;
    return this.runGenerate(true);
  },

  retryGenerate() {
    return this.runGenerate(false);
  },

  runGenerate() {
    const page = this;
    if (this.requesting) {
      return Promise.resolve();
    }
    this.requesting = true;
    this.setData({
      status: 'generating',
      loading: false,
      generating: true,
      slowHint: false,
      errorCode: '',
      errorActions: [],
    });
    this.startSlowTimer();

    const idempotencyKey = this.ensureIdempotencyKey();

    return api
      .getMyProfile()
      .then(function (res) {
        if (res.statusCode === 200 && res.data && typeof res.data.version === 'number') {
          return api.generatePlan(res.data.version, idempotencyKey);
        }
        page.showError(res, 'generate');
        return null;
      })
      .then(function (res) {
        if (!res) {
          return;
        }
        if ((res.statusCode === 200 || res.statusCode === 201) && res.data && res.data.id) {
          page.applyPlan(res.data);
          wx.showToast({
            title: res.statusCode === 201 ? '训练计划已生成' : '已读取近期计划',
            icon: 'success',
          });
          return;
        }
        page.showError(res, 'generate');
      })
      .catch(function (error) {
        page.showNetworkError(error, 'generate');
      })
      .then(function () {
        page.requesting = false;
        page.clearSlowTimer();
        if (page.data.status === 'generating') {
          page.setData({ generating: false });
        }
      });
  },

  applyPlan(plan) {
    const weeks = Array.isArray(plan.weeks) ? plan.weeks : [];
    const activeIndex = weeks.length > 0 ? weeks[0].weekIndex : 0;
    const explanations = planView.formatExplanations(plan.explanations);
    const moreCount = explanations.length - 1;

    // 原始计划只保留在页面实例内，不写入 data / 本地缓存，减少 setData 体积与明文落盘风险
    this.activePlan = plan;

    this.setData({
      status: 'plan',
      loading: false,
      generating: false,
      slowHint: false,
      plan: planView.formatPlanHeader(plan),
      restrictions: planView.formatRestrictions(plan.restrictions),
      explanations: explanations,
      explanationsExpanded: false,
      showMoreExplanations: moreCount > 0,
      explanationToggleText: moreCount > 0 ? '展开其余 ' + moreCount + ' 条说明' : '',
      weekTabs: planView.buildWeekTabs(weeks, activeIndex),
      activeWeekIndex: activeIndex,
      activeWeek: weeks.length > 0 ? planView.formatWeek(weeks[0]) : null,
      disclaimer: plan.disclaimer || planView.DEFAULT_DISCLAIMER,
      intensityNote: planView.INTENSITY_NOTE,
      errorCode: '',
      errorActions: [],
    });
  },

  showEmpty() {
    this.activePlan = null;
    this.setData({
      status: 'empty',
      loading: false,
      generating: false,
      slowHint: false,
      plan: null,
      restrictions: [],
      explanations: [],
      explanationsExpanded: false,
      showMoreExplanations: false,
      explanationToggleText: '',
      weekTabs: [],
      activeWeekIndex: 0,
      activeWeek: null,
      errorCode: '',
      errorActions: [],
      errorTitle: '',
      errorMessage: '',
      errorHint: '',
      errorMetaText: '',
      disclaimer: planView.DEFAULT_DISCLAIMER,
    });
  },

  showError(response, context) {
    const body = bodyError(response);
    const code = body.code || '';
    const guide = buildErrorGuide(code, context);
    const statusCode = response && response.statusCode ? response.statusCode : 0;

    this.activePlan = null;
    this.setData({
      status: 'error',
      loading: false,
      generating: false,
      slowHint: false,
      plan: null,
      restrictions: [],
      explanations: [],
      explanationsExpanded: false,
      showMoreExplanations: false,
      weekTabs: [],
      activeWeek: null,
      errorTitle: guide.title,
      errorMessage: body.message || guide.fallbackMessage,
      errorHint: guide.hint,
      errorCode: code,
      errorMetaText: buildErrorMeta(statusCode, code, body.requestId),
      errorActions: guide.actions,
    });
  },

  showNetworkError(error, context) {
    const detail = error && error.message ? '（' + error.message + '）' : '';
    this.activePlan = null;
    this.setData({
      status: 'error',
      loading: false,
      generating: false,
      slowHint: false,
      plan: null,
      restrictions: [],
      explanations: [],
      explanationsExpanded: false,
      showMoreExplanations: false,
      weekTabs: [],
      activeWeek: null,
      errorTitle: '网络连接失败',
      errorMessage: '无法连接计划服务，请检查网络后重试。',
      errorHint: '本地联调请确认 API 已启动，并在微信开发者工具中关闭合法域名校验' + detail + '。',
      errorCode: 'NETWORK_ERROR',
      errorMetaText: '错误码 NETWORK_ERROR',
      errorActions: [
        context === 'generate'
          ? { key: 'retry-generate', label: '重试生成', kind: 'primary' }
          : { key: 'retry-load', label: '重新读取', kind: 'primary' },
        HOME_ACTION,
      ],
    });
  },

  selectWeek(event) {
    const index = Number(event.currentTarget.dataset.index);
    const plan = this.activePlan;
    if (!plan || !Array.isArray(plan.weeks)) {
      return;
    }
    let target = null;
    plan.weeks.forEach(function (week) {
      if (week.weekIndex === index) {
        target = week;
      }
    });
    if (!target) {
      return;
    }
    this.setData({
      activeWeekIndex: index,
      weekTabs: planView.buildWeekTabs(plan.weeks, index),
      activeWeek: planView.formatWeek(target),
    });
  },

  toggleExplanations() {
    const expanded = !this.data.explanationsExpanded;
    const moreCount = this.data.explanations.length - 1;
    this.setData({
      explanationsExpanded: expanded,
      explanationToggleText:
        expanded || moreCount <= 0 ? '收起说明' : '展开其余 ' + moreCount + ' 条说明',
    });
  },

  onErrorAction(event) {
    const action = event.currentTarget.dataset.action;
    if (action === 'regenerate') {
      this.regeneratePlan();
      return;
    }
    if (action === 'retry-generate') {
      this.retryGenerate();
      return;
    }
    if (action === 'retry-load' || action === 'read-current') {
      this.loadCurrentPlan();
      return;
    }
    if (action === 'view-profile') {
      wx.redirectTo({ url: '/pages/profile-result/profile-result' });
      return;
    }
    if (action === 'create-profile') {
      wx.navigateTo({ url: '/pages/profile/profile' });
      return;
    }
    if (action === 'home') {
      wx.reLaunch({ url: '/pages/index/index' });
    }
  },

  goProfileResult() {
    wx.redirectTo({ url: '/pages/profile-result/profile-result' });
  },
});
