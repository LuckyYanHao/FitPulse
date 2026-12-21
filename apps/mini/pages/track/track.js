/**
 * 训练执行页（R-TRACK-001 F-02/F-03/F-04/F-05/F-06/F-07/F-08/F-09）。
 *
 * 契约：docs/tech/R-TRACK-001-training-api.openapi.yaml（2.1.0）
 * 边界：
 * - 完成度、会话状态、安全等级、冷却窗口全部读服务端返回值，端侧不复算、不改写；
 * - 端侧只为「立即停止」做保守预判（只加严），不等网络就停止动作与休息计时；
 * - 症状/疼痛属 S3：仅随请求发送，不写日志、不落本地缓存；
 * - L3 终态不可回退：命中后全屏不可关闭，且不展示打卡成功。
 */
const api = require('../../utils/request');
const trackView = require('../../utils/track-view');
const auth = require('../../utils/auth');

/** 休息计时刷新间隔（PRD TM-03：仅用于触发重绘，剩余时间以时间戳计算） */
const REST_TICK_MS = 500;

function createEventId() {
  const template = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx';
  return template.replace(/[xy]/g, function (char) {
    const random = (Math.random() * 16) | 0;
    const value = char === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

function createIdempotencyKey() {
  return 'mini-finish-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

function bodyError(response) {
  return (response && response.data && response.data.error) || {};
}

function buildRpeChips(selected) {
  return trackView.RPE_OPTIONS.map(function (option) {
    return { value: option.value, label: option.label, active: option.value === selected };
  });
}

function buildPainChips(selected) {
  const chips = [];
  for (let score = 0; score <= 10; score += 1) {
    chips.push({
      value: score,
      label: score === 0 ? '0 无痛' : String(score),
      active: score === selected,
    });
  }
  return chips;
}

function buildAreaChips(selected) {
  return trackView.PAIN_AREA_OPTIONS.map(function (option) {
    return { value: option.value, label: option.label, active: option.value === selected };
  });
}

function buildSymptomChips(selected) {
  const list = Array.isArray(selected) ? selected : [];
  return trackView.SYMPTOM_OPTIONS.map(function (option) {
    return {
      value: option.value,
      label: option.label,
      active: list.indexOf(option.value) >= 0,
    };
  });
}

function emptyFeedbackState() {
  return {
    visible: false,
    painScore: 0,
    painArea: '',
    symptomCodes: [],
    painChips: buildPainChips(0),
    areaChips: buildAreaChips(''),
    symptomChips: buildSymptomChips([]),
    submitting: false,
    error: '',
  };
}

function emptyFinishState() {
  return {
    visible: false,
    sessionRpe: 0,
    painScore: 0,
    painArea: '',
    symptomCodes: [],
    rpeChips: buildRpeChips(0),
    painChips: buildPainChips(0),
    areaChips: buildAreaChips(''),
    symptomChips: buildSymptomChips([]),
    submitting: false,
    error: '',
    missingHint: '',
  };
}

function emptyL3State() {
  return {
    visible: false,
    messageCode: '',
    title: trackView.STOP_TITLE,
    message: '',
    eventId: '',
    pendingSync: false,
    syncText: '',
  };
}

Page({
  data: {
    status: 'loading',
    errorTitle: '',
    errorMessage: '',
    errorHint: '',
    errorActions: [],
    summary: null,
    exercises: [],
    current: null,
    cursorText: '',
    allDone: false,
    progressText: '',
    progressPercent: 0,
    rest: { active: false, remainText: '00:00', remainSec: 0, totalText: '00:00', ended: false },
    rpeChips: buildRpeChips(0),
    currentRpe: 0,
    loadValue: '',
    showLoadInput: false,
    notice: { visible: false, kind: '', text: '' },
    feedback: emptyFeedbackState(),
    finish: emptyFinishState(),
    l3: emptyL3State(),
    disclaimer: trackView.TRACK_DISCLAIMER,
    safetyCopyVersion: '—',
  },

  onLoad(query) {
    if (!auth.guardPage()) {
      return;
    }
    const params = query || {};
    this.records = {};
    this.pendingReplacement = {};
    this.continuedAfterWarning = false;
    this.finishIdempotencyKey = null;
    this.localStopActive = false;
    this.sessionRaw = null;

    const sessionId = params.id ? decodeURIComponent(params.id) : '';
    if (sessionId) {
      this.loadSession(sessionId);
      return;
    }
    this.loadCurrentSession();
  },

  onShow() {
    // 切后台/锁屏恢复：按时间戳重算休息（PRD TM-04）
    if (this.data.rest.active) {
      this.startRestTicker();
      this.tickRest();
    }
  },

  onHide() {
    this.clearRestTicker();
  },

  onUnload() {
    this.clearRestTicker();
  },

  loadCurrentSession() {
    const page = this;
    this.setData({ status: 'loading' });
    return api
      .getCurrentTrainingSession()
      .then(function (res) {
        if (res.statusCode === 200 && res.data && res.data.id) {
          page.applySession(res.data);
          return;
        }
        if (res.statusCode === 404) {
          page.setData({
            status: 'error',
            errorTitle: '没有进行中的训练',
            errorMessage: '当前没有可继续的训练会话。',
            errorHint: '请回到计划页选择今日训练后开始。',
            errorActions: [{ key: 'plan', label: '返回计划页', kind: 'primary' }],
          });
          return;
        }
        page.handleLoadFailure(res);
      })
      .catch(function (error) {
        page.setData({
          status: 'error',
          errorTitle: '网络连接失败',
          errorMessage: '无法连接训练服务。',
          errorHint: error.message || '请确认网络后重试。',
          errorActions: [{ key: 'retry', label: '重试', kind: 'primary' }],
        });
      });
  },

  loadSession(sessionId) {
    const page = this;
    this.setData({ status: 'loading' });
    return api
      .getTrainingSession(sessionId)
      .then(function (res) {
        if (res.statusCode === 200 && res.data && res.data.id) {
          page.applySession(res.data);
          return;
        }
        page.handleLoadFailure(res);
      })
      .catch(function (error) {
        page.setData({
          status: 'error',
          errorTitle: '网络连接失败',
          errorMessage: '无法连接训练服务。',
          errorHint: error.message || '请确认网络后重试。',
          errorActions: [{ key: 'retry', label: '重试', kind: 'primary' }],
        });
      });
  },

  handleLoadFailure(response) {
    const body = bodyError(response);
    const code = body.code || '';
    if (response.statusCode === 409) {
      this.setData({
        status: 'error',
        errorTitle: '会话状态不允许继续',
        errorMessage: body.message || '本次训练已结束。',
        errorHint: '请回到计划页查看当前计划。',
        errorActions: [{ key: 'plan', label: '返回计划页', kind: 'primary' }],
      });
      return;
    }
    this.setData({
      status: 'error',
      errorTitle: code === 'UNAUTHENTICATED' ? '登录状态已失效' : '训练会话读取失败',
      errorMessage: body.message || '训练服务暂时不可用，请稍后重试。',
      errorHint:
        code === 'UNAUTHENTICATED'
          ? '登录状态已失效，请重新登录后重试。'
          : '记录未丢失：已同步的组记录由服务端保存。',
      errorActions: [{ key: 'retry', label: '重试', kind: 'primary' }],
    });
  },

  /** 应用服务端会话：组记录以服务端返回为准，端侧只在内存中维护最新快照 */
  applySession(session) {
    this.sessionRaw = session;
    this.pendingReplacement = this.pendingReplacement || {};
    this.continuedAfterWarning = this.continuedAfterWarning === true;
    const records = {};
    (session.sets || []).forEach(function (set) {
      records[set.exerciseIndex + ':' + set.setIndex] = {
        status: set.status,
        performedExerciseId: set.performedExerciseId || '',
      };
    });
    this.records = records;

    const summary = trackView.summarizeSession(session);
    if (session.status !== 'in_progress') {
      // 终态：只展示结果，不允许继续记录（L3 不展示打卡成功）
      if (session.effectiveLevel === 'L3' || session.status === 'aborted') {
        this.setData({
          status: 'stopped',
          summary: summary,
          disclaimer: trackView.TRACK_DISCLAIMER,
          safetyCopyVersion: summary.safetyCopyVersion,
          l3: {
            visible: true,
            messageCode: '',
            title: trackView.STOP_TITLE,
            message:
              '本次训练已因你上报不适而终止，不再接受训练记录。如症状持续或加重，请及时就医。本提示不构成医疗诊断。',
            eventId: '',
            pendingSync: false,
            syncText: '',
          },
        });
        return;
      }
      this.setData({
        status: 'error',
        errorTitle: '本次训练已结束',
        errorMessage: '该会话状态为「' + summary.statusText + '」，不能再继续记录。',
        errorHint: '可在计划页查看当日训练或重新开始。',
        errorActions: [{ key: 'plan', label: '返回计划页', kind: 'primary' }],
      });
      return;
    }

    this.setData({
      status: 'ready',
      summary: summary,
      disclaimer: trackView.TRACK_DISCLAIMER,
      safetyCopyVersion: summary.safetyCopyVersion,
      feedback: emptyFeedbackState(),
      finish: emptyFinishState(),
      l3: emptyL3State(),
    });
    this.refreshViews();
  },

  /** 重新计算当前组、组状态与进度（全部来自服务端会话 + 内存组记录） */
  refreshViews() {
    const session = this.sessionRaw;
    if (!session) {
      return;
    }
    // 该动作已无剩余组时清掉替换标记（替换只对未开始组生效，EX-38）
    (session.exercises || []).forEach(function (exercise) {
      const counts = trackView.countRecords(exercise, this.records);
      if (counts.remaining === 0) {
        delete this.pendingReplacement[exercise.exerciseIndex];
      }
    }, this);

    const cursor = trackView.resolveCursor(session, this.records);
    const exercises = trackView.buildExerciseList(
      session,
      this.records,
      cursor,
      this.pendingReplacement,
    );
    const current = trackView.buildCurrentView(session, cursor, this.pendingReplacement);
    const planned = Number(session.plannedSets) || 0;
    let completed = 0;
    let skipped = 0;
    Object.keys(this.records).forEach(function (key) {
      if (this.records[key].status === 'completed') {
        completed += 1;
      }
      if (this.records[key].status === 'skipped') {
        skipped += 1;
      }
    }, this);
    const percent = planned > 0 ? Math.min(100, Math.round((completed / planned) * 100)) : 0;

    this.setData({
      exercises: exercises,
      current: current,
      cursorText: current
        ? '当前：' + current.name + ' · ' + current.setText
        : '所有计划组已记录，可结束打卡',
      allDone: !cursor,
      progressText:
        (session.sessionType === 'active_recovery' ? '已完成 ' : '已完成 ') +
        completed +
        ' / ' +
        planned +
        ' 组' +
        (skipped > 0 ? ' · 跳过 ' + skipped + ' 组' : ''),
      progressPercent: percent,
      showLoadInput: Boolean(current && current.showLoadInput),
      currentRpe: 0,
      rpeChips: buildRpeChips(0),
      loadValue: '',
    });
  },

  /* ------------------------------------------------------------ 组间休息 */

  clearRestTicker() {
    if (this.restTimer) {
      clearInterval(this.restTimer);
      this.restTimer = null;
    }
  },

  startRestTicker() {
    const page = this;
    this.clearRestTicker();
    this.restTimer = setInterval(function () {
      page.tickRest();
    }, REST_TICK_MS);
  },

  startRest(restSec) {
    const seconds = Number(restSec) || 0;
    if (seconds <= 0) {
      return;
    }
    this.restTotalSec = seconds;
    this.restExtendedSec = 0;
    this.restEndsAt = Date.now() + seconds * 1000;
    this.restVibrated = false;
    this.setData({
      rest: {
        active: true,
        remainText: trackView.formatClock(seconds),
        remainSec: seconds,
        totalText: trackView.formatClock(seconds),
        ended: false,
      },
    });
    this.startRestTicker();
  },

  /** 以目标结束时间戳计算剩余（PRD TM-02），不累加 interval 计数 */
  tickRest() {
    if (!this.restEndsAt) {
      return;
    }
    const remainMs = this.restEndsAt - Date.now();
    const remain = Math.max(0, Math.ceil(remainMs / 1000));
    const ended = remain <= 0;
    this.setData({
      rest: {
        active: true,
        remainText: trackView.formatClock(remain),
        remainSec: remain,
        totalText: trackView.formatClock((this.restTotalSec || 0) + (this.restExtendedSec || 0)),
        ended: ended,
      },
    });
    if (ended && !this.restVibrated) {
      this.restVibrated = true;
      if (typeof wx.vibrateShort === 'function') {
        wx.vibrateShort({ type: 'medium' });
      }
    }
  },

  skipRest() {
    this.clearRestTicker();
    this.restEndsAt = null;
    this.setData({
      rest: { active: false, remainText: '00:00', remainSec: 0, totalText: '00:00', ended: false },
    });
  },

  /** 加时：上限为原休息 + 60 秒（PRD TM-06） */
  extendRest() {
    if (!this.data.rest.active) {
      return;
    }
    const cap = (this.restTotalSec || 0) + 60;
    const extended = Math.min((this.restExtendedSec || 0) + 15, 60);
    if (extended === this.restExtendedSec) {
      wx.showToast({ title: '已达加时上限', icon: 'none' });
      return;
    }
    this.restExtendedSec = extended;
    this.restEndsAt = Date.now() + Math.max(0, this.restEndsAt - Date.now()) + 15 * 1000;
    this.restVibrated = false;
    this.tickRest();
    if (cap > 0) {
      wx.showToast({ title: '已加 15 秒', icon: 'none' });
    }
  },

  /* ------------------------------------------------------------ 组记录 */

  buildSetPayload(status, extra) {
    const current = this.data.current;
    const payload = {
      exerciseIndex: current.exerciseIndex,
      setIndex: current.setIndex,
      status: status,
      recordedAt: new Date().toISOString(),
    };
    const replacement = this.pendingReplacement[current.exerciseIndex];
    if (replacement && replacement.exerciseId) {
      payload.performedExerciseId = replacement.exerciseId;
    }
    const merged = extra || {};
    Object.keys(merged).forEach(function (key) {
      payload[key] = merged[key];
    });
    return payload;
  },

  completeSet() {
    const page = this;
    const current = this.data.current;
    if (this.data.status !== 'ready' || !current || this.recording) {
      return Promise.resolve();
    }
    const extra = {};
    if (this.data.showLoadInput && this.data.loadValue !== '') {
      const load = Number(this.data.loadValue);
      if (isFinite(load) && load >= 0 && load <= 500) {
        extra.actualLoadKg = load;
      }
    }
    if (this.data.currentRpe) {
      extra.rpe = this.data.currentRpe;
    }
    const restSec = current.restSec;
    this.recording = true;
    this.setData({ 'notice.visible': false });

    return api
      .recordTrainingSet(this.data.summary.sessionId, this.buildSetPayload('completed', extra))
      .then(function (res) {
        page.recording = false;
        if (res.statusCode === 201 || res.statusCode === 200) {
          const replacement = page.pendingReplacement[current.exerciseIndex];
          page.records[current.exerciseIndex + ':' + current.setIndex] = {
            status: 'completed',
            performedExerciseId: replacement ? replacement.exerciseId : '',
          };
          page.applyProgress(res.data && res.data.progress);
          page.refreshViews();
          page.startRest(restSec);
          return;
        }
        page.handleTrackFailure(res, 'set');
      })
      .catch(function (error) {
        page.recording = false;
        page.showNotice('retry', '本组暂未同步：' + (error.message || '网络异常') + '，请重试。');
      })
      .then(function () {
        page.recording = false;
      });
  },

  applyProgress(progress) {
    if (!progress || !this.sessionRaw) {
      return;
    }
    this.sessionRaw.plannedSets = progress.plannedSets;
    this.sessionRaw.completedSets = progress.completedSets;
    this.sessionRaw.skippedSets = progress.skippedSets;
    this.sessionRaw.completionRate = progress.completionRate;
    this.setData({ summary: trackView.summarizeSession(this.sessionRaw) });
  },

  skipSet() {
    const page = this;
    const current = this.data.current;
    if (this.data.status !== 'ready' || !current || this.recording) {
      return;
    }
    const labels = trackView.SKIP_REASON_OPTIONS.map(function (item) {
      return item.label;
    });
    wx.showActionSheet({
      itemList: labels,
      success(result) {
        const reason = trackView.SKIP_REASON_OPTIONS[result.tapIndex];
        if (!reason) {
          return;
        }
        page.recording = true;
        api
          .recordTrainingSet(
            page.data.summary.sessionId,
            page.buildSetPayload('skipped', { skipReason: reason.value }),
          )
          .then(function (res) {
            page.recording = false;
            if (res.statusCode === 201 || res.statusCode === 200) {
              page.records[current.exerciseIndex + ':' + current.setIndex] = {
                status: 'skipped',
                performedExerciseId: '',
              };
              page.applyProgress(res.data && res.data.progress);
              page.refreshViews();
              if (reason.value === 'pain') {
                // EX-21：跳过原因选 pain 必须联动第 9 节疼痛上报
                page.openFeedback();
              }
              return;
            }
            page.handleTrackFailure(res, 'set');
          })
          .catch(function (error) {
            page.recording = false;
            page.showNotice(
              'retry',
              '本组暂未同步：' + (error.message || '网络异常') + '，请重试。',
            );
          });
      },
    });
  },

  skipExercise() {
    const page = this;
    const current = this.data.current;
    if (this.data.status !== 'ready' || !current || this.recording) {
      return;
    }
    wx.showModal({
      title: '跳过整个动作',
      content:
        '将把「' + current.name + '」剩余组标记为跳过。跳过计入完成度分母，不会按已完成计算。',
      confirmText: '确定跳过',
      cancelText: '取消',
      success(modalRes) {
        if (!modalRes.confirm) {
          return;
        }
        page.skipRemainingSets();
      },
    });
  },

  skipRemainingSets() {
    const page = this;
    const session = this.sessionRaw;
    if (!session) {
      return Promise.resolve();
    }
    const targets = [];
    (session.exercises || []).forEach(function (exercise) {
      if (page.data.current && exercise.exerciseIndex !== page.data.current.exerciseIndex) {
        return;
      }
      for (let setIndex = 1; setIndex <= exercise.sets; setIndex += 1) {
        if (!page.records[exercise.exerciseIndex + ':' + setIndex]) {
          targets.push({ exerciseIndex: exercise.exerciseIndex, setIndex: setIndex });
        }
      }
    });
    if (targets.length === 0) {
      return Promise.resolve();
    }
    this.recording = true;

    const chain = targets.reduce(function (promise, target) {
      return promise.then(function (stop) {
        if (stop) {
          return stop;
        }
        return api
          .recordTrainingSet(page.data.summary.sessionId, {
            exerciseIndex: target.exerciseIndex,
            setIndex: target.setIndex,
            status: 'skipped',
            skipReason: 'other',
            recordedAt: new Date().toISOString(),
          })
          .then(function (res) {
            if (res.statusCode === 201 || res.statusCode === 200) {
              page.records[target.exerciseIndex + ':' + target.setIndex] = {
                status: 'skipped',
                performedExerciseId: '',
              };
              page.applyProgress(res.data && res.data.progress);
              return false;
            }
            page.handleTrackFailure(res, 'set');
            return true;
          });
      });
    }, Promise.resolve(false));

    return chain
      .then(function () {
        page.recording = false;
        page.refreshViews();
      })
      .catch(function (error) {
        page.recording = false;
        page.showNotice('retry', '部分组暂未同步：' + (error.message || '网络异常') + '。');
      });
  },

  replaceExercise() {
    const page = this;
    const current = this.data.current;
    if (this.data.status !== 'ready' || !current) {
      return;
    }
    let target = null;
    (this.sessionRaw.exercises || []).forEach(function (exercise) {
      if (exercise.exerciseIndex === current.exerciseIndex) {
        target = exercise;
      }
    });
    if (!target || !Array.isArray(target.alternatives) || target.alternatives.length === 0) {
      wx.showToast({ title: '该动作没有计划内替代动作', icon: 'none' });
      return;
    }
    const names = target.alternatives.map(function (item) {
      return item.name;
    });
    wx.showActionSheet({
      itemList: names.slice(0, 6),
      success(result) {
        const alt = target.alternatives[result.tapIndex];
        if (!alt) {
          return;
        }
        page.pendingReplacement[current.exerciseIndex] = {
          exerciseId: alt.exerciseId,
          name: alt.name,
        };
        page.refreshViews();
        wx.showToast({ title: '已切换为' + alt.name, icon: 'none' });
      },
    });
  },

  cancelReplacement() {
    const current = this.data.current;
    if (!current) {
      return;
    }
    delete this.pendingReplacement[current.exerciseIndex];
    this.refreshViews();
  },

  onLoadInput(event) {
    this.setData({ loadValue: event.detail.value });
  },

  selectSetRpe(event) {
    const value = Number(event.currentTarget.dataset.value);
    this.setData({ currentRpe: value, rpeChips: buildRpeChips(value) });
  },

  /* ------------------------------------------------------------ 不适上报 */

  openFeedback() {
    if (this.data.status !== 'ready') {
      return;
    }
    this.setData({
      feedback: {
        visible: true,
        painScore: 0,
        painArea: '',
        symptomCodes: [],
        painChips: buildPainChips(0),
        areaChips: buildAreaChips(''),
        symptomChips: buildSymptomChips([]),
        submitting: false,
        error: '',
      },
    });
  },

  closeFeedback() {
    this.setData({ 'feedback.visible': false });
  },

  toggleFeedbackSymptom(event) {
    const value = event.currentTarget.dataset.value;
    const list = (this.data.feedback.symptomCodes || []).slice();
    const index = list.indexOf(value);
    if (index >= 0) {
      list.splice(index, 1);
    } else {
      list.push(value);
    }
    this.setData({
      'feedback.symptomCodes': list,
      'feedback.symptomChips': buildSymptomChips(list),
      'feedback.error': '',
    });
  },

  selectFeedbackPain(event) {
    const value = Number(event.currentTarget.dataset.value);
    this.setData({
      'feedback.painScore': value,
      'feedback.painChips': buildPainChips(value),
      'feedback.error': '',
    });
  },

  selectFeedbackArea(event) {
    const value = event.currentTarget.dataset.value;
    const next = this.data.feedback.painArea === value ? '' : value;
    this.setData({
      'feedback.painArea': next,
      'feedback.areaChips': buildAreaChips(next),
    });
  },

  /**
   * 上报不适：端侧先按内置基线保守预判（命中立即 L3 停止，不等网络），
   * 服务端返回后取 effectiveLevel=max(端侧, 服务端)——只升不降。
   */
  submitFeedback() {
    const page = this;
    const feedback = this.data.feedback;
    if (feedback.submitting) {
      return Promise.resolve();
    }
    const hasSymptom = feedback.symptomCodes.length > 0;
    const painScore = Number(feedback.painScore);
    if (!hasSymptom && !(painScore > 0)) {
      this.setData({ 'feedback.error': '请选择疼痛分值（0 表示无痛）或勾选不适症状。' });
      return Promise.resolve();
    }

    const pre = trackView.localPreEvaluate({
      painScore: painScore,
      painArea: feedback.painArea,
      symptomCodes: feedback.symptomCodes,
    });

    const payload = {
      type: hasSymptom ? 'symptom' : 'pain',
      painScore: painScore,
      symptomCodes: feedback.symptomCodes,
      clientLevel: pre.level === 'L3' ? 'L3' : 'none',
      continuedAfterWarning: this.continuedAfterWarning === true,
      occurredAt: new Date().toISOString(),
      eventId: createEventId(),
    };
    if (feedback.painArea) {
      payload.painArea = feedback.painArea;
    }

    if (pre.level === 'L3') {
      this.localStopActive = true;
      this.showL3({
        messageCode: pre.messageCode,
        message: '',
        pendingSync: true,
      });
    }

    this.setData({ 'feedback.submitting': true, 'feedback.error': '' });

    return api
      .submitTrainingFeedback(this.data.summary.sessionId, payload)
      .then(function (res) {
        page.setData({ 'feedback.submitting': false });
        if (res.statusCode === 201 && res.data) {
          page.handleFeedbackResult(res.data, pre);
          return;
        }
        if (pre.level === 'L3') {
          page.updateL3Sync(true, '安全停止已提交失败，请稍后重试同步');
        }
        page.handleTrackFailure(res, 'feedback');
      })
      .catch(function (error) {
        page.setData({ 'feedback.submitting': false });
        if (pre.level === 'L3') {
          page.updateL3Sync(true, '已停止（待同步）：' + (error.message || '网络异常'));
          return;
        }
        page.setData({
          'feedback.error': '网络异常：' + (error.message || '请稍后重试') + '（本次未记录）',
        });
      });
  },

  handleFeedbackResult(body, pre) {
    const level = body.effectiveLevel;
    const action = body.action;
    const messageCode = body.messageCode || '';

    if (level === 'L3' || action === 'aborted_session') {
      this.localStopActive = true;
      this.showL3({
        messageCode: messageCode,
        message: body.message || '',
        eventId: body.eventId || '',
        pendingSync: Boolean(body.sessionUpdatePending),
      });
      return;
    }

    // 端侧已判 L3 时不允许因服务端返回低等级而回退（PRD §9.4.4）
    if (this.localStopActive) {
      this.updateL3Sync(false, '已停止：安全事件已记录（eventId ' + (body.eventId || '—') + '）');
      return;
    }

    this.setData({ 'feedback.visible': false });

    if (level === 'L2') {
      const copy = trackView.warnCopyOf(messageCode);
      this.warnL2(body.message || copy.message);
      return;
    }
    if (level === 'L1') {
      this.showNotice('mild', body.message || trackView.SAFETY_WARN_COPY.SAFETY_ADVICE_MILD_PAIN);
      return;
    }
    this.showNotice('info', '已记录你的反馈。');
  },

  warnL2(message) {
    const page = this;
    wx.showModal({
      title: '建议停止本次训练',
      content: message,
      confirmText: '停止本次训练',
      cancelText: '我已缓解，继续',
      success(modalRes) {
        if (modalRes.confirm) {
          page.continuedAfterWarning = false;
          page.openFinish({
            painScore: page.data.feedback.painScore,
            painArea: page.data.feedback.painArea,
            symptomCodes: page.data.feedback.symptomCodes,
          });
          return;
        }
        page.continuedAfterWarning = true;
        page.showNotice('warn', '已继续训练：请降低强度并留意症状，如加重请立即停止。');
      },
    });
  },

  /* ------------------------------------------------------------ 结束打卡 */

  openFinish(prefill) {
    if (this.data.status !== 'ready') {
      return;
    }
    const preset = prefill || {};
    const rpe = Number(preset.sessionRpe) || 0;
    const pain = Number(preset.painScore) || 0;
    const symptoms = Array.isArray(preset.symptomCodes) ? preset.symptomCodes : [];
    const area = preset.painArea || '';
    this.setData({
      finish: {
        visible: true,
        sessionRpe: rpe,
        painScore: pain,
        painArea: area,
        symptomCodes: symptoms,
        rpeChips: buildRpeChips(rpe),
        painChips: buildPainChips(pain),
        areaChips: buildAreaChips(area),
        symptomChips: buildSymptomChips(symptoms),
        submitting: false,
        error: '',
        missingHint: this.buildMissingHint(),
      },
    });
  },

  buildMissingHint() {
    const session = this.sessionRaw;
    if (!session) {
      return '';
    }
    let missing = 0;
    (session.exercises || []).forEach(function (exercise) {
      for (let setIndex = 1; setIndex <= exercise.sets; setIndex += 1) {
        if (!this.records[exercise.exerciseIndex + ':' + setIndex]) {
          missing += 1;
        }
      }
    }, this);
    if (missing === 0) {
      return '';
    }
    return '还有 ' + missing + ' 组未记录：结束后将按「跳过」保存，不计入完成。';
  },

  closeFinish() {
    this.setData({ 'finish.visible': false, 'finish.error': '' });
  },

  selectFinishRpe(event) {
    const value = Number(event.currentTarget.dataset.value);
    this.setData({
      'finish.sessionRpe': value,
      'finish.rpeChips': buildRpeChips(value),
      'finish.error': '',
    });
  },

  selectFinishPain(event) {
    const value = Number(event.currentTarget.dataset.value);
    this.setData({
      'finish.painScore': value,
      'finish.painChips': buildPainChips(value),
      'finish.error': '',
    });
  },

  selectFinishArea(event) {
    const value = event.currentTarget.dataset.value;
    const next = this.data.finish.painArea === value ? '' : value;
    this.setData({ 'finish.painArea': next, 'finish.areaChips': buildAreaChips(next) });
  },

  toggleFinishSymptom(event) {
    const value = event.currentTarget.dataset.value;
    const list = (this.data.finish.symptomCodes || []).slice();
    const index = list.indexOf(value);
    if (index >= 0) {
      list.splice(index, 1);
    } else {
      list.push(value);
    }
    this.setData({
      'finish.symptomCodes': list,
      'finish.symptomChips': buildSymptomChips(list),
      'finish.error': '',
    });
  },

  /**
   * 结束打卡：Idempotency-Key 必填；version 取服务端最新值。
   * finish 先过红旗判定器——命中 L3 一律展示终止页，绝不展示打卡成功（N-04 / FN-02）。
   */
  submitFinish() {
    const page = this;
    const finish = this.data.finish;
    if (finish.submitting) {
      return Promise.resolve();
    }
    if (!finish.sessionRpe) {
      this.setData({ 'finish.error': '请选择整体 RPE（1–10，必填）。' });
      return Promise.resolve();
    }
    if (!this.finishIdempotencyKey) {
      this.finishIdempotencyKey = createIdempotencyKey();
    }
    const payload = {
      sessionRpe: Number(finish.sessionRpe),
      painScore: Number(finish.painScore) || 0,
      client: 'mini',
      version: 0,
    };
    if (finish.painArea) {
      payload.painArea = finish.painArea;
    }
    if (finish.symptomCodes.length > 0) {
      payload.symptomCodes = finish.symptomCodes;
    }

    this.setData({ 'finish.submitting': true, 'finish.error': '' });

    return api
      .getTrainingSession(this.data.summary.sessionId)
      .then(function (res) {
        if (res.statusCode === 200 && res.data && typeof res.data.version === 'number') {
          payload.version = res.data.version;
          return page.postFinish(payload);
        }
        if (res.statusCode === 404) {
          page.setData({
            'finish.submitting': false,
            'finish.error': '未找到该训练会话，请返回计划页。',
          });
          return null;
        }
        return page.postFinish(payload);
      })
      .catch(function (error) {
        page.setData({
          'finish.submitting': false,
          'finish.error': '获取会话版本失败：' + (error.message || '网络异常'),
        });
      });
  },

  postFinish(payload, retryCount) {
    const page = this;
    const attempt = retryCount || 0;
    return api
      .finishTrainingSession(this.data.summary.sessionId, payload, this.finishIdempotencyKey)
      .then(function (res) {
        if (res.statusCode === 201 && res.data) {
          page.setData({ 'finish.submitting': false, 'finish.visible': false });
          wx.redirectTo({
            url:
              '/pages/track-result/track-result?id=' +
              encodeURIComponent(page.data.summary.sessionId),
          });
          return;
        }
        const body = bodyError(res);
        const guide = trackView.guideTrackError(body.code, body.details, 'finish');

        if (guide.kind === 'l3') {
          const pre = trackView.localPreEvaluate({
            painScore: payload.painScore,
            painArea: payload.painArea,
            symptomCodes: payload.symptomCodes,
          });
          page.localStopActive = true;
          page.setData({ 'finish.submitting': false, 'finish.visible': false });
          page.showL3({
            messageCode: pre.level === 'L3' ? pre.messageCode : 'SAFETY_STOP_UNKNOWN_SYMPTOM',
            message: body.message || guide.message,
            eventId: guide.safetyEventId || '',
            pendingSync: false,
          });
          return;
        }
        if (guide.kind === 'version' && attempt < 1) {
          // VERSION_CONFLICT：以服务端最新版本重试一次（PRD 17.1）
          payload.version = guide.currentVersion;
          return page.postFinish(payload, attempt + 1);
        }
        if (guide.kind === 'ended') {
          page.setData({ 'finish.submitting': false, 'finish.visible': false });
          wx.showModal({
            title: '本次训练已结束',
            content: body.message || '会话已在其他端结束，将以服务端结果为准。',
            showCancel: false,
            confirmText: '查看结果',
            success() {
              wx.redirectTo({
                url:
                  '/pages/track-result/track-result?id=' +
                  encodeURIComponent(page.data.summary.sessionId),
              });
            },
          });
          return;
        }
        const prefix = body.code === 'RECORDING_UNAVAILABLE' ? '暂未保存成功：' : '';
        page.setData({
          'finish.submitting': false,
          'finish.error':
            prefix + (body.message || guide.message) + (guide.hint ? ' ' + guide.hint : ''),
        });
      })
      .catch(function (error) {
        page.setData({
          'finish.submitting': false,
          'finish.error':
            '暂未保存成功：' +
            (error.message || '网络异常') +
            '。未获得服务端确认前不会展示打卡成功。',
        });
      });
  },

  /* ------------------------------------------------------------ L3 终止 */

  /**
   * L3 全屏终止：停止休息计时、禁止继续记录；文案取内置 safety-copy-v1（服务端 message 优先）。
   */
  showL3(input) {
    const payload = input || {};
    const copy = trackView.stopCopyOf(payload.messageCode);
    this.clearRestTicker();
    this.restEndsAt = null;
    this.setData({
      status: 'stopped',
      rest: { active: false, remainText: '00:00', remainSec: 0, totalText: '00:00', ended: false },
      'feedback.visible': false,
      'feedback.submitting': false,
      'finish.visible': false,
      'finish.submitting': false,
      l3: {
        visible: true,
        messageCode: copy.messageCode,
        title: copy.title,
        message: payload.message || copy.message,
        eventId: payload.eventId || '',
        pendingSync: Boolean(payload.pendingSync),
        syncText: payload.pendingSync
          ? '已停止（待同步）：网络恢复后会自动重试记录本次安全事件。'
          : '',
      },
    });
    if (typeof wx.vibrateShort === 'function') {
      wx.vibrateShort({ type: 'heavy' });
    }
  },

  updateL3Sync(pending, text) {
    this.setData({ 'l3.pendingSync': pending, 'l3.syncText': text });
  },

  retrySafetySync() {
    const page = this;
    if (this.syncingSafety) {
      return;
    }
    this.syncingSafety = true;
    api
      .submitTrainingFeedback(this.data.summary.sessionId, {
        type: 'symptom',
        symptomDetailLost: true,
        clientLevel: 'L3',
        reasonCategory: 'offline_safety_stop',
        occurredAt: new Date().toISOString(),
        eventId: createEventId(),
      })
      .then(function (res) {
        page.syncingSafety = false;
        if (res.statusCode === 201 && res.data) {
          page.updateL3Sync(
            false,
            '已同步：安全事件已记录（eventId ' + (res.data.eventId || '—') + '）。',
          );
          return;
        }
        const body = bodyError(res);
        page.updateL3Sync(
          true,
          '仍未同步（' + (body.code || res.statusCode) + '）：' + (body.message || '请稍后重试'),
        );
      })
      .catch(function (error) {
        page.syncingSafety = false;
        page.updateL3Sync(true, '仍未同步：' + (error.message || '网络异常'));
      });
  },

  viewStoppedResult() {
    wx.redirectTo({
      url: '/pages/track-result/track-result?id=' + encodeURIComponent(this.data.summary.sessionId),
    });
  },

  exitToPlan() {
    wx.redirectTo({ url: '/pages/plan/plan' });
  },

  /* ------------------------------------------------------------ 错误与提示 */

  handleTrackFailure(response, context) {
    const body = bodyError(response);
    const guide = trackView.guideTrackError(body.code, body.details, context);

    if (guide.kind === 'l3') {
      this.showL3({
        messageCode: 'SAFETY_STOP_UNKNOWN_SYMPTOM',
        message: body.message || guide.message,
        eventId: guide.safetyEventId || '',
      });
      return;
    }
    if (guide.kind === 'ended') {
      const page = this;
      this.clearRestTicker();
      wx.showModal({
        title: guide.title,
        content: (body.message || guide.message) + ' ' + (guide.hint || ''),
        confirmText: '查看结果',
        cancelText: '返回计划',
        success(modalRes) {
          if (modalRes.confirm) {
            wx.redirectTo({
              url:
                '/pages/track-result/track-result?id=' +
                encodeURIComponent(page.data.summary.sessionId),
            });
            return;
          }
          page.exitToPlan();
        },
      });
      return;
    }
    if (guide.kind === 'replacement') {
      const current = this.data.current;
      if (current) {
        delete this.pendingReplacement[current.exerciseIndex];
        this.refreshViews();
      }
      this.showNotice(
        'warn',
        (body.message || guide.message) + ' 请选择其他替代动作或跳过该动作。',
      );
      return;
    }
    this.showNotice('retry', body.message || guide.message);
  },

  showNotice(kind, text) {
    this.setData({ notice: { visible: true, kind: kind, text: text } });
  },

  dismissNotice() {
    this.setData({ 'notice.visible': false });
  },

  onErrorAction(event) {
    const action = event.currentTarget.dataset.action;
    if (action === 'plan') {
      this.exitToPlan();
      return;
    }
    if (action === 'retry') {
      this.loadCurrentSession();
    }
  },

  onFinishEntry() {
    this.openFinish();
  },
});
