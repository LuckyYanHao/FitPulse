const api = require('../../utils/request');
const planView = require('../../utils/plan-view');
const trackView = require('../../utils/track-view');
const auth = require('../../utils/auth');

/** 生成超过该时长时给出「可稍后查看」提示（PRD 11.3） */
const SLOW_HINT_DELAY = 8000;

const HOME_ACTION = { key: 'home', label: '返回首页', kind: 'ghost' };

function createIdempotencyKey() {
  return 'mini-plan-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

function createStartIdempotencyKey() {
  return 'mini-track-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

/** 开始训练卡片初始态：无计划/错误态时使用，避免残留上一次的确认与阻断信息 */
function emptyStartState() {
  return {
    visible: false,
    weekIndex: 0,
    dayOptions: [],
    selectedDay: 0,
    selectedTitle: '',
    selectedTypeLabel: '',
    selectedIsRecovery: false,
    isToday: false,
    restHint: '',
    blockItems: [],
    startAllowed: false,
    disabledReason: '',
    disabled: true,
    startText: '开始训练',
    ack: { required: false, checked: false, eventId: '', eventAt: '', text: '' },
    notice: {
      visible: false,
      kind: '',
      title: '',
      message: '',
      hint: '',
      actions: [],
      sessionId: '',
    },
    cooldown: { active: false, text: '' },
    starting: false,
    localDate: trackView.localDateString(),
  };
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
        title: '登录状态已失效',
        fallbackMessage: '缺少有效的登录态。',
        hint: '登录状态已失效，请重新登录后重试。',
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
    start: emptyStartState(),
  },

  onLoad(query) {
    if (!auth.guardPage()) {
      return;
    }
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

  /** 从训练页返回时刷新计划与执行准入（冷却/阻断状态以服务端为准） */
  onShow() {
    if (!this.showedOnce) {
      this.showedOnce = true;
      return;
    }
    if (this.data.status === 'plan') {
      this.loadCurrentPlan();
    }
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
      start: this.buildStartState(plan, true),
    });
  },

  /**
   * 开始训练卡片：
   * - 可开始与否只依据服务端 `startAllowed`（PRD VR-10），端侧不推断；
   * - 当日训练日由本地日期定位（EX-02），服务端开始时会独立复算并校验周/日；
   * - 24–72h 冷却确认（N-03）与 0–24h 硬阻断信息来自服务端错误响应，端侧不自算。
   */
  buildStartState(plan, resetServerState) {
    const state = emptyStartState();
    const previous = this.data.start || {};
    // 重新读取计划时清空上一次的错误/确认上下文：冷却与确认窗口只认服务端本轮响应
    const ack = resetServerState ? state.ack : previous.ack || state.ack;
    const cooldown = resetServerState ? state.cooldown : previous.cooldown || state.cooldown;
    const notice = resetServerState ? state.notice : previous.notice || state.notice;
    const resolved = trackView.resolveTrainingDay(plan);
    const week = resolved.week;
    if (!week) {
      return state;
    }

    const todayDay = resolved.dayOfWeek;
    const fallbackDay = resolved.todaySession
      ? todayDay
      : resolved.nextSession
        ? resolved.nextSession.dayOfWeek
        : 0;
    let selectedDay = this.selectedStartDay;
    if (!selectedDay) {
      selectedDay = fallbackDay;
    }

    const dayOptions = trackView.buildDayOptions(week, selectedDay, todayDay);
    let selected = null;
    dayOptions.forEach(function (item) {
      if (item.dayOfWeek === selectedDay) {
        selected = item;
      }
    });
    if (!selected && dayOptions.length > 0) {
      selected = dayOptions[0];
      selectedDay = selected.dayOfWeek;
    }

    const startAllowed = plan.startAllowed !== false;
    const blockItems = trackView.explainStartBlockReasons(plan.startBlockReasons);
    const todaySession = resolved.todaySession;
    let restHint = '';
    if (!todaySession) {
      restHint =
        '今天是休息日' +
        (resolved.nextSession
          ? '，下一个训练日是' + trackView.WEEKDAY_LABELS[resolved.nextSession.dayOfWeek - 1]
          : '') +
        '。可选择本周其他训练日补练或提前练。';
    }

    let disabledReason = '';
    if (!startAllowed) {
      disabledReason = blockItems.length > 0 ? blockItems[0].label : '当前计划不允许开始训练';
    }
    if (cooldown.active) {
      disabledReason = '冷却期内不能开始训练';
    }

    return {
      visible: true,
      weekIndex: week.weekIndex,
      dayOptions: dayOptions,
      selectedDay: selectedDay,
      selectedTitle: selected ? selected.title : '',
      selectedTypeLabel: selected ? selected.sessionTypeLabel : '',
      selectedIsRecovery: Boolean(selected && selected.isRecovery),
      isToday: selectedDay === todayDay,
      restHint: restHint,
      blockItems: blockItems,
      startAllowed: startAllowed,
      disabledReason: disabledReason,
      disabled: !startAllowed || Boolean(cooldown.active),
      startText: startAllowed ? '开始训练' : '暂不可开始',
      ack: ack,
      notice: notice,
      cooldown: cooldown,
      starting: false,
      localDate: trackView.localDateString(),
    };
  },

  selectStartDay(event) {
    const day = Number(event.currentTarget.dataset.day);
    if (!day) {
      return;
    }
    this.selectedStartDay = day;
    const plan = this.activePlan;
    if (!plan) {
      return;
    }
    this.setData({ start: this.buildStartState(plan, false) });
  },

  toggleSafetyAck(event) {
    const detail = (event && event.detail) || {};
    const checked = typeof detail.value === 'boolean' ? detail.value : !this.data.start.ack.checked;
    this.setData({ 'start.ack.checked': checked });
  },

  /** 关闭 24–72h 确认层：不发起请求（PRD 禁止自动重试） */
  cancelSafetyAck() {
    this.setData({
      'start.ack.required': false,
      'start.ack.checked': false,
      'start.ack.eventId': '',
      'start.ack.eventAt': '',
      'start.notice.visible': false,
    });
  },

  /**
   * 开始训练：附 client=mini 与 localDate；24–72h 窗口内必须显式确认并绑定最近 L3 事件。
   * 任何失败都不创建会话，也不在端侧伪造"已开始"。
   */
  startTraining() {
    const page = this;
    const plan = this.activePlan;
    const start = this.data.start;
    if (!plan || this.starting) {
      return Promise.resolve();
    }
    if (!start.startAllowed) {
      wx.showToast({ title: start.disabledReason || '当前不可开始', icon: 'none' });
      return Promise.resolve();
    }
    if (start.cooldown.active) {
      wx.showToast({ title: '冷却期内不能开始训练', icon: 'none' });
      return Promise.resolve();
    }
    if (start.ack.required && !start.ack.checked) {
      wx.showToast({ title: '请先勾选确认已了解风险', icon: 'none' });
      return Promise.resolve();
    }
    if (!start.isToday) {
      const dateLabel = trackView.WEEKDAY_LABELS[start.selectedDay - 1] || '所选训练日';
      return new Promise(function (resolve) {
        wx.showModal({
          title: '确认非今日训练',
          content:
            '你选择了本周的' + dateLabel + '（非今天）。记录会按实际训练时间保存，计划安排不变。',
          confirmText: '继续开始',
          cancelText: '取消',
          success(modalRes) {
            if (modalRes.confirm) {
              page.submitStart().then(resolve);
              return;
            }
            resolve();
          },
        });
      });
    }
    return this.submitStart();
  },

  submitStart() {
    const page = this;
    const plan = this.activePlan;
    const start = this.data.start;
    if (!plan || this.starting) {
      return Promise.resolve();
    }
    this.starting = true;
    if (!this.startIdempotencyKey) {
      this.startIdempotencyKey = createStartIdempotencyKey();
    }
    this.setData({ 'start.starting': true, 'start.notice.visible': false });

    const payload = {
      planId: plan.id,
      weekIndex: start.weekIndex,
      dayOfWeek: start.selectedDay,
      client: 'mini',
      localDate: start.localDate,
    };
    if (start.ack.required && start.ack.checked) {
      payload.safetyStopAcknowledged = true;
      if (start.ack.eventId) {
        payload.acknowledgedSafetyEventId = start.ack.eventId;
      }
    }

    return api
      .startTrainingSession(payload, this.startIdempotencyKey)
      .then(function (res) {
        if (
          (res.statusCode === 201 || res.statusCode === 200) &&
          res.data &&
          (res.data.id || res.data.sessionId)
        ) {
          page.startIdempotencyKey = null;
          page.setData({
            'start.starting': false,
            'start.ack.required': false,
            'start.ack.checked': false,
            'start.notice.visible': false,
          });
          const sessionId = res.data.id || res.data.sessionId;
          wx.navigateTo({ url: '/pages/track/track?id=' + encodeURIComponent(sessionId) });
          return;
        }
        page.handleStartFailure(res);
      })
      .catch(function (error) {
        page.setData({
          'start.starting': false,
          'start.notice.visible': true,
          'start.notice.kind': 'network',
          'start.notice.title': '网络连接失败',
          'start.notice.message': '无法连接训练服务，本次未开始训练。',
          'start.notice.hint': error.message || '请确认网络后重试。',
          'start.notice.actions': [{ key: 'retry-start', label: '重试开始', kind: 'primary' }],
        });
      })
      .then(function () {
        page.starting = false;
      });
  },

  handleStartFailure(response) {
    const body = bodyError(response);
    const code = body.code || '';
    const details = body.details;
    const guide = trackView.guideStartError(code, details);
    const notice = {
      visible: true,
      kind: guide.kind,
      title: guide.title,
      message: body.message || guide.message,
      hint: guide.hint || '',
      actions: [],
      sessionId: guide.sessionId || '',
      reasons: guide.reasons || [],
    };

    if (guide.kind === 'ack') {
      notice.message = guide.message;
      notice.hint = guide.hint || '';
      this.setData({
        'start.starting': false,
        'start.ack.required': true,
        'start.ack.checked': false,
        'start.ack.eventId': guide.ackEventId || '',
        'start.ack.eventAt': guide.ackEventAt || '',
        'start.ack.text': trackView.SAFETY_WARN_COPY.SAFETY_ADVICE_COOLDOWN,
        'start.notice': notice,
      });
      return;
    }

    if (guide.kind === 'cooldown') {
      notice.actions = [{ key: 'reload-plan', label: '重新读取计划', kind: 'primary' }];
      this.setData({
        'start.starting': false,
        'start.ack.required': false,
        'start.ack.checked': false,
        'start.cooldown.active': true,
        'start.cooldown.text': guide.hint,
        'start.disabled': true,
        'start.disabledReason': '冷却期内不能开始训练',
        'start.startText': '冷却期内不可开始',
        'start.notice': notice,
      });
      return;
    }

    if (guide.kind === 'blocked') {
      notice.actions = [{ key: 'reload-plan', label: '重新读取计划', kind: 'primary' }];
      this.setData({
        'start.starting': false,
        'start.startAllowed': false,
        'start.disabled': true,
        'start.disabledReason':
          guide.reasons && guide.reasons.length > 0 ? guide.reasons[0].label : '暂不可开始',
        'start.startText': '暂不可开始',
        'start.blockItems': guide.reasons || [],
        'start.notice': notice,
      });
      return;
    }

    if (guide.kind === 'in-progress') {
      notice.actions = [
        { key: 'continue-session', label: '继续该训练', kind: 'primary' },
        { key: 'reload-plan', label: '重新读取计划', kind: 'ghost' },
      ];
      this.setData({
        'start.starting': false,
        'start.notice': notice,
      });
      return;
    }

    if (guide.kind === 'recovery-unavailable') {
      notice.actions = [{ key: 'reload-plan', label: '返回计划', kind: 'primary' }];
      this.setData({
        'start.starting': false,
        'start.disabled': true,
        'start.disabledReason': '今日仅建议休息',
        'start.startText': '今日仅建议休息',
        'start.notice': notice,
      });
      return;
    }

    const action = code === 'UNAUTHENTICATED' ? 'home' : 'retry-start';
    notice.actions = [
      {
        key: action,
        label: code === 'UNAUTHENTICATED' ? '返回首页' : '重试开始',
        kind: 'primary',
      },
    ];
    this.setData({
      'start.starting': false,
      'start.notice': notice,
    });
  },

  onStartNoticeAction(event) {
    const action = event.currentTarget.dataset.action;
    if (action === 'retry-start') {
      this.startIdempotencyKey = null;
      this.submitStart();
      return;
    }
    if (action === 'continue-session') {
      const sessionId = this.data.start.notice.sessionId;
      if (sessionId) {
        wx.navigateTo({ url: '/pages/track/track?id=' + encodeURIComponent(sessionId) });
        return;
      }
      this.loadCurrentPlan();
      return;
    }
    if (action === 'reload-plan') {
      this.selectedStartDay = 0;
      this.setData({ start: emptyStartState() });
      this.loadCurrentPlan();
      return;
    }
    if (action === 'view-profile') {
      wx.redirectTo({ url: '/pages/profile-result/profile-result' });
      return;
    }
    if (action === 'regenerate') {
      this.regeneratePlan();
      return;
    }
    if (action === 'home') {
      wx.reLaunch({ url: '/pages/index/index' });
    }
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
      start: emptyStartState(),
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
      start: emptyStartState(),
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
      start: emptyStartState(),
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

  goHistory() {
    wx.navigateTo({ url: '/pages/history/history' });
  },
});
