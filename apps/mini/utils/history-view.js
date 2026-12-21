/**
 * 训练历史展示层（小程序端）。
 *
 * 契约：docs/tech/R-TRACK-001-training-api.openapi.yaml（2.2.0 / F-10）
 * PRD：docs/product/R-TRACK-001-训练执行与记录PRD.md §11
 *
 * 边界（双端同源原则）：
 * - 状态、完成度、时长、安全等级全部以服务端返回值为准，端侧只做格式化；
 * - 历史列表只拿到摘要（hasSafetyEvent/effectiveLevel），疼痛与症状明细只能来自详情接口；
 * - 时间范围筛选只生成查询参数（from 含、to 不含），不做任何统计或周切分；
 * - 历史记录属健康数据：本模块不写缓存、不落日志。
 */
const trackView = require('./track-view');

/** 每页条数与契约默认值一致（HI-01） */
const PAGE_LIMIT = 20;

const WEEK_MS = 7 * 24 * 3600 * 1000;

/** HI-03：状态文案固定，不展示诊断性描述 */
const STATUS_META = {
  completed: { label: '已完成', className: 'ok' },
  aborted: { label: '因不适终止', className: 'danger' },
  skipped: { label: '已跳过', className: 'neutral' },
  auto_closed: { label: '自动结束', className: 'neutral' },
};

const STATUS_FILTERS = [
  { value: '', label: '全部状态' },
  { value: 'completed', label: '已完成' },
  { value: 'aborted', label: '因不适终止' },
  { value: 'skipped', label: '已跳过' },
  { value: 'auto_closed', label: '自动结束' },
];

/** HI-05：MVP 至少提供最近 4 周 / 最近 12 周 */
const RANGE_FILTERS = [
  { value: 'all', label: '全部时间', weeks: 0 },
  { value: '4w', label: '最近 4 周', weeks: 4 },
  { value: '12w', label: '最近 12 周', weeks: 12 },
];

const STOP_REASON_LABELS = {
  red_flag: '因红旗症状终止',
  user_quit: '用户主动结束',
  timeout: '超时自动结束',
  plan_stale: '计划过期结束',
};

const SET_STATUS_META = {
  completed: { label: '完成', className: 'done' },
  skipped: { label: '跳过', className: 'skipped' },
};

const SKIP_REASON_LABELS = {};
trackView.SKIP_REASON_OPTIONS.forEach(function (item) {
  SKIP_REASON_LABELS[item.value] = item.label;
});

function dateTextOf(value) {
  const text = trackView.formatDateTime(value);
  return text === '—' ? '—' : text.slice(0, 10);
}

function timeTextOf(value) {
  const text = trackView.formatDateTime(value);
  return text === '—' ? '' : text.slice(11);
}

function weekdayTextOf(dayOfWeek) {
  return trackView.WEEKDAY_LABELS[dayOfWeek - 1] || '—';
}

/** HI-04：旧计划记录显式标注，避免与当前计划混淆 */
function planTextOf(item) {
  const version = item.planVersion ? 'v' + item.planVersion : '';
  if (item.planSuperseded) {
    return version ? '旧计划 ' + version : '旧计划';
  }
  return version ? '计划 ' + version : '';
}

function safetyMarkOf(item) {
  const level = item.effectiveLevel || '';
  if (!item.hasSafetyEvent && !level) {
    return { text: '', className: '' };
  }
  return {
    text: level ? '安全事件 ' + level : '有安全事件',
    className: level === 'L3' ? 'safety--danger' : 'safety--caution',
  };
}

/** 列表摘要 → 展示模型（字段全部来自服务端，端侧不推断） */
function formatHistoryItem(item) {
  const status = STATUS_META[item.status] || { label: '已结束', className: 'neutral' };
  const isRecovery = item.sessionType === 'active_recovery';
  const safety = safetyMarkOf(item);
  return {
    id: item.id,
    title: item.sessionTitle || '训练记录',
    dateText: dateTextOf(item.startedAt),
    timeText: timeTextOf(item.startedAt),
    weekText: '第 ' + item.weekIndex + ' 周 · ' + weekdayTextOf(item.dayOfWeek),
    planText: planTextOf(item),
    sessionTypeLabel: trackView.SESSION_TYPE_LABELS[item.sessionType] || '训练',
    statusLabel: status.label,
    statusClass: status.className,
    completionText: isRecovery ? '不适用' : trackView.formatPercent(item.completionRate),
    durationText: trackView.formatDurationCN(item.durationSec),
    setsText:
      '完成 ' +
      (Number(item.completedSets) || 0) +
      ' / 计划 ' +
      (Number(item.plannedSets) || 0) +
      ' 组',
    rpeText: item.sessionRpe ? 'RPE ' + item.sessionRpe : 'RPE —',
    safetyText: safety.text,
    safetyClass: safety.className,
  };
}

/** 历史分页响应 → 列表展示模型；hasMore/nextCursor 只认服务端返回值 */
function formatHistoryPage(page) {
  const body = page || {};
  const items = Array.isArray(body.items) ? body.items : [];
  return {
    items: items.map(formatHistoryItem),
    hasMore: body.hasMore === true,
    nextCursor: body.nextCursor || '',
    disclaimer: body.disclaimer || trackView.TRACK_DISCLAIMER,
  };
}

/**
 * 时间范围 → 查询窗口（左闭右开 `[from, to)`）。
 * `to` 固定为筛选生效时刻，翻页时复用同一窗口，避免翻页过程中窗口漂移。
 */
function buildRangeWindow(rangeValue, now) {
  let weeks = 0;
  RANGE_FILTERS.forEach(function (item) {
    if (item.value === rangeValue) {
      weeks = item.weeks;
    }
  });
  if (!weeks) {
    return { from: '', to: '' };
  }
  const end = now ? new Date(now) : new Date();
  const start = new Date(end.getTime() - weeks * WEEK_MS);
  return { from: start.toISOString(), to: end.toISOString() };
}

function formatFilterOptions(options, selected) {
  return options.map(function (item) {
    return { value: item.value, label: item.label, active: item.value === selected };
  });
}

function setDetailText(set) {
  const parts = [];
  if (typeof set.actualReps === 'number') {
    parts.push('实际 ' + set.actualReps + ' 次');
  }
  if (typeof set.actualDurationSec === 'number') {
    parts.push('实际 ' + trackView.formatDurationCN(set.actualDurationSec));
  }
  if (typeof set.actualLoadKg === 'number') {
    parts.push('负荷 ' + set.actualLoadKg + ' kg');
  }
  if (typeof set.rpe === 'number') {
    parts.push('RPE ' + set.rpe);
  }
  if (set.status === 'skipped' && set.skipReason) {
    parts.push('原因：' + (SKIP_REASON_LABELS[set.skipReason] || set.skipReason));
  }
  if (set.replacedFromExerciseId && set.performedExerciseId) {
    parts.push('替换动作：' + set.performedExerciseId);
  }
  return parts.join(' · ');
}

function buildSetRows(exercise, recordsByIndex) {
  const rows = [];
  const total = Number(exercise.sets) || 0;
  for (let setIndex = 1; setIndex <= total; setIndex += 1) {
    const set = recordsByIndex[setIndex] || null;
    const meta = set ? SET_STATUS_META[set.status] || SET_STATUS_META.skipped : null;
    rows.push({
      key: (exercise.exerciseIndex || 0) + ':' + setIndex,
      label: '第 ' + setIndex + ' 组',
      statusText: meta ? meta.label : '未记录',
      statusClass: meta ? meta.className : 'none',
      detailText: set ? setDetailText(set) : '',
    });
  }
  return rows;
}

/** 详情接口返回的 sets 按 exerciseIndex 分组；计划内动作顺序优先，其余追加在后 */
function buildSetGroups(session) {
  const sets = Array.isArray(session.sets) ? session.sets : [];
  const byExercise = {};
  sets.forEach(function (set) {
    const index = typeof set.exerciseIndex === 'number' ? set.exerciseIndex : 0;
    if (!byExercise[index]) {
      byExercise[index] = {};
    }
    byExercise[index][set.setIndex] = set;
  });

  const groups = [];
  const exercises = Array.isArray(session.exercises) ? session.exercises : [];
  exercises.forEach(function (exercise) {
    const records = byExercise[exercise.exerciseIndex] || {};
    groups.push({
      key: String(exercise.exerciseIndex),
      name: exercise.name,
      metaText: '计划 ' + (Number(exercise.sets) || 0) + ' 组',
      rows: buildSetRows(exercise, records),
    });
    delete byExercise[exercise.exerciseIndex];
  });

  Object.keys(byExercise).forEach(function (index) {
    const sorted = Object.keys(byExercise[index])
      .map(function (key) {
        return byExercise[index][key];
      })
      .sort(function (a, b) {
        return a.setIndex - b.setIndex;
      });
    const rows = sorted.map(function (set) {
      const meta = SET_STATUS_META[set.status] || SET_STATUS_META.skipped;
      return {
        key: index + ':' + set.setIndex,
        label: '第 ' + set.setIndex + ' 组',
        statusText: meta.label,
        statusClass: meta.className,
        detailText: setDetailText(set),
      };
    });
    groups.push({
      key: index,
      name: (sorted[0] && sorted[0].exerciseName) || '其他动作',
      metaText: '计划外记录 ' + rows.length + ' 组',
      rows: rows,
    });
  });

  return groups;
}

function buildSafetyView(session) {
  const level = session.effectiveLevel || '';
  const symptomChips = trackView.symptomLabels(session.symptomCodes);
  const painRecorded = typeof session.painScore === 'number' && session.painScore > 0;
  const aborted = session.status === 'aborted';
  const visible = Boolean(level || aborted || painRecorded || symptomChips.length > 0);
  if (!visible) {
    return { visible: false };
  }

  let title = '本次训练记录了不适';
  let advice = '请留意身体反应，必要时咨询专业医生；本记录不构成医疗诊断。';
  if (aborted) {
    title = '本次因你上报不适而终止';
    advice = '如症状持续、加重或出现胸痛、呼吸困难、晕厥，请立即就医；本记录不构成医疗诊断。';
  } else if (level === 'L2') {
    advice = '训练后上报了不适，已记录安全事件。建议降低负荷并延长休息，必要时咨询医生。';
  } else if (level === 'L1') {
    advice = '训练中上报了轻度不适，已记录。建议降低负荷并延长休息。';
  }

  return {
    visible: true,
    title: title,
    advice: advice,
    levelText: level ? level + '（服务端判定）' : '—',
    painText: painRecorded
      ? session.painScore +
        ' / 10' +
        (session.painArea ? '（' + trackView.painAreaLabel(session.painArea) + '）' : '')
      : '未记录',
    symptomChips: symptomChips,
    stopReasonText: session.stopReason
      ? STOP_REASON_LABELS[session.stopReason] || session.stopReason
      : '',
  };
}

/** 详情（复用 GET /training-sessions/{id}）→ 只读展示模型 */
function formatHistoryDetail(session) {
  const status = STATUS_META[session.status] || { label: '已结束', className: 'neutral' };
  const isRecovery = session.sessionType === 'active_recovery';
  const planVersion = session.planVersion ? 'v' + session.planVersion : '—';
  return {
    id: session.id,
    title: session.sessionTitle || '训练记录',
    statusLabel: status.label,
    statusClass: status.className,
    weekText: '第 ' + session.weekIndex + ' 周 · ' + weekdayTextOf(session.dayOfWeek),
    sessionTypeLabel: trackView.SESSION_TYPE_LABELS[session.sessionType] || '训练',
    planText: session.planSuperseded ? '旧计划 ' + planVersion : '计划 ' + planVersion,
    startedAtText: trackView.formatDateTime(session.startedAt),
    endedAtText: trackView.formatDateTime(session.endedAt),
    durationText: trackView.formatDurationCN(session.durationSec),
    rpeText: session.sessionRpe ? String(session.sessionRpe) : '—',
    completionText: isRecovery
      ? '不适用（恢复日不计完成度）'
      : trackView.formatPercent(session.completionRate),
    setsText:
      '完成 ' +
      (Number(session.completedSets) || 0) +
      ' / 计划 ' +
      (Number(session.plannedSets) || 0) +
      ' 组' +
      (Number(session.skippedSets) > 0 ? ' · 跳过 ' + session.skippedSets + ' 组' : ''),
    sessionCompletedText: session.sessionCompleted ? '已记录打卡' : '未完成打卡',
    versionRows: [
      { label: '计划 ID', value: session.planId || '—' },
      { label: '计划版本', value: planVersion },
      { label: '画像版本', value: session.profileVersion ? 'v' + session.profileVersion : '—' },
      { label: '规则集版本', value: session.rulesetVersion || '—' },
    ],
    setGroups: buildSetGroups(session),
    safety: buildSafetyView(session),
    disclaimer: session.disclaimer || trackView.FINISH_DISCLAIMER,
  };
}

/**
 * 错误码 → 端侧引导。文案优先使用服务端 error.message，本函数只补标题与可执行动作。
 * context: 'list' | 'detail'
 */
function guideHistoryError(code, statusCode, context) {
  const isDetail = context === 'detail';
  switch (code) {
    case 'UNAUTHENTICATED':
      return {
        title: '身份校验失败',
        message: '缺少有效的身份信息（401）。',
        hint: '请确认登录态或本地联调身份配置后重试。',
        canReset: false,
      };
    case 'VALIDATION_ERROR':
      return {
        title: '筛选条件有误',
        message: '请求参数校验未通过。',
        hint: '请重置筛选条件后重试。',
        canReset: true,
      };
    case 'NOT_FOUND':
      return {
        title: isDetail ? '未找到该训练记录' : '未找到训练历史',
        message: isDetail ? '未找到可访问的训练记录。' : '未找到可访问的训练历史。',
        hint: '记录可能已随画像/账号删除，或不属于当前账号。',
        canReset: false,
      };
    case 'RECORDING_UNAVAILABLE':
      return {
        title: '记录服务暂不可用',
        message: '训练记录服务暂不可用，请稍后重试。',
        hint: '未获得服务端响应前不会展示缓存或示例数据。',
        canReset: false,
      };
    default:
      if (statusCode === 404) {
        return {
          title: isDetail ? '未找到该训练记录' : '未找到训练历史',
          message: '未找到可访问的训练记录。',
          hint: '记录可能已随画像/账号删除，或不属于当前账号。',
          canReset: false,
        };
      }
      if (statusCode === 401) {
        return {
          title: '身份校验失败',
          message: '缺少有效的身份信息（401）。',
          hint: '请确认登录态或本地联调身份配置后重试。',
          canReset: false,
        };
      }
      return {
        title: isDetail ? '训练详情读取失败' : '训练历史读取失败',
        message: '训练历史服务暂时不可用，请稍后重试。',
        hint: '请检查网络后重试；若持续失败请联系客服。',
        canReset: false,
      };
  }
}

module.exports = {
  PAGE_LIMIT: PAGE_LIMIT,
  STATUS_META: STATUS_META,
  STATUS_FILTERS: STATUS_FILTERS,
  RANGE_FILTERS: RANGE_FILTERS,
  STOP_REASON_LABELS: STOP_REASON_LABELS,
  formatHistoryItem: formatHistoryItem,
  formatHistoryPage: formatHistoryPage,
  buildRangeWindow: buildRangeWindow,
  formatFilterOptions: formatFilterOptions,
  buildSetGroups: buildSetGroups,
  formatHistoryDetail: formatHistoryDetail,
  guideHistoryError: guideHistoryError,
};
