/**
 * 训练计划展示层（小程序端）。
 *
 * 契约来源：docs/tech/R-PLAN-001-plan-api.openapi.yaml
 * 边界：只做「字段 → 展示文案」的格式化，不复算强度、风险或规则；
 * 可执行性以服务端 `executable` / `staleNotice` 为准，端侧不自行判定过期。
 */

/** rules-v1 textValidation.requiredDisclaimer（服务端未下发时的兜底） */
const DEFAULT_DISCLAIMER =
  '本计划基于你填写的健康信息生成，仅供健身参考，不构成医疗诊断、治疗建议或用药指导。如有疾病、伤病或不适，请咨询专业医生。';

const INTENSITY_NOTE =
  'RPE 为自觉用力程度（1–10），10 代表力竭；训练时建议保留 2–3 次余力。心率区间为最大心率百分比，仅供健身参考。';

const GOAL_LABELS = {
  fat_loss: '减脂',
  muscle_gain: '增肌',
  endurance: '耐力提升',
  general_fitness: '综合体能',
  rehabilitation: '康复训练',
};

const PHASE_LABELS = {
  adaptation: '适应期',
  accumulation: '递增期',
  deload: '减量期',
};

const RESTRICTION_LEVEL_META = {
  none: { label: '无特殊限制', className: 'neutral' },
  caution: { label: '强度受限', className: 'caution' },
  medical_clearance_required: { label: '需医疗评估 · 仅低强度', className: 'high' },
};

const GENERATOR_META = {
  rule_baseline: { label: '标准安全模板', className: 'neutral' },
  llm: { label: '个性化生成', className: 'brand' },
};

const SESSION_TYPE_META = {
  training: { label: '训练', className: 'training' },
  active_recovery: { label: '主动恢复', className: 'recovery' },
};

const EXPLANATION_SOURCE_LABELS = {
  risk: '安全限制',
  profile: '画像与目标',
  progression: '周期进阶',
  fallback: '安全兜底',
};

const EQUIPMENT_LABELS = {
  bodyweight: '徒手',
  band: '弹力带',
  dumbbell: '哑铃',
  machine: '器械',
  barbell: '杠铃',
  kettlebell: '壶铃',
  cardio_machine: '有氧器械',
};

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function pad(value) {
  return value < 10 ? '0' + value : '' + value;
}

function formatDateTime(value) {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  if (isNaN(date.getTime())) {
    return '—';
  }
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
}

function formatDuration(seconds) {
  const total = Number(seconds);
  if (!isFinite(total) || total <= 0) {
    return '—';
  }
  if (total < 60) {
    return Math.round(total) + ' 秒';
  }
  const minutes = Math.floor(total / 60);
  const rest = Math.round(total % 60);
  return rest > 0 ? minutes + ' 分 ' + rest + ' 秒' : minutes + ' 分钟';
}

function formatIntensity(intensity) {
  if (!intensity || !intensity.type) {
    return '按体感调整';
  }
  const range =
    intensity.min === intensity.max ? String(intensity.min) : intensity.min + '–' + intensity.max;
  if (intensity.type === 'rpe') {
    return 'RPE ' + range;
  }
  if (intensity.type === 'hr_zone') {
    return '心率 ' + range + '% HRmax';
  }
  if (intensity.type === 'percent_1rm') {
    return '1RM ' + range + '%';
  }
  return '强度 ' + range;
}

function formatVolume(exercise) {
  if (exercise.reps && typeof exercise.reps.min === 'number') {
    const range =
      exercise.reps.min === exercise.reps.max
        ? String(exercise.reps.min)
        : exercise.reps.min + '–' + exercise.reps.max;
    return range + ' 次';
  }
  if (typeof exercise.durationSec === 'number') {
    return '每组 ' + formatDuration(exercise.durationSec);
  }
  return '按计划完成';
}

function formatRest(restSec) {
  const seconds = Number(restSec);
  if (!isFinite(seconds) || seconds <= 0) {
    return '无组间休息';
  }
  if (seconds < 60) {
    return '休息 ' + Math.round(seconds) + ' 秒';
  }
  return '休息 ' + formatDuration(seconds);
}

function formatAlternatives(alternatives) {
  const list = Array.isArray(alternatives) ? alternatives : [];
  const names = list
    .map(function (item) {
      return item && item.name ? item.name : '';
    })
    .filter(function (name) {
      return Boolean(name);
    });
  return names.length > 0 ? names.join(' / ') : '暂无替代动作';
}

function formatExercise(exercise) {
  return {
    exerciseId: exercise.exerciseId,
    name: exercise.name,
    equipmentLabel: EQUIPMENT_LABELS[exercise.equipment] || '器械',
    setsText: exercise.sets + ' 组',
    volumeText: formatVolume(exercise),
    intensityText: formatIntensity(exercise.intensity),
    restText: formatRest(exercise.restSec),
    alternativesText: formatAlternatives(exercise.alternatives),
    notes: exercise.notes || '',
    hasRpe: Boolean(exercise.intensity && exercise.intensity.type === 'rpe'),
  };
}

function formatItems(block) {
  const items = block && Array.isArray(block.items) ? block.items : [];
  return items.map(function (item) {
    return {
      name: item.name,
      durationText: formatDuration(item.durationSec),
    };
  });
}

function formatBlockDuration(block) {
  if (!block) {
    return '—';
  }
  const minutes = Number(block.durationMinutes);
  return isFinite(minutes) && minutes > 0 ? minutes + ' 分钟' : '按需';
}

function findBlock(blocks, type) {
  for (let index = 0; index < blocks.length; index += 1) {
    if (blocks[index] && blocks[index].type === type) {
      return blocks[index];
    }
  }
  return null;
}

function formatSession(session) {
  const blocks = Array.isArray(session.blocks) ? session.blocks : [];
  const warmup = findBlock(blocks, 'warmup');
  const main = findBlock(blocks, 'main');
  const cooldown = findBlock(blocks, 'cooldown');
  const exercises =
    main && Array.isArray(main.exercises)
      ? main.exercises.map(function (exercise) {
          return formatExercise(exercise);
        })
      : [];
  const typeMeta = SESSION_TYPE_META[session.sessionType] || SESSION_TYPE_META.training;

  return {
    key: session.dayOfWeek + '-' + session.title,
    dayLabel: WEEKDAY_LABELS[session.dayOfWeek - 1] || '—',
    sessionTypeLabel: typeMeta.label,
    typeClass: typeMeta.className,
    title: session.title,
    durationText: session.durationMinutes + ' 分钟',
    warmupDurationText: formatBlockDuration(warmup),
    warmup: formatItems(warmup),
    mainDurationText: formatBlockDuration(main),
    exercises: exercises,
    cooldownDurationText: formatBlockDuration(cooldown),
    cooldown: formatItems(cooldown),
    hasRpe: exercises.some(function (exercise) {
      return exercise.hasRpe;
    }),
  };
}

function formatWeek(week) {
  const sessions = (Array.isArray(week.sessions) ? week.sessions.slice() : []).sort(
    function (a, b) {
      return a.dayOfWeek - b.dayOfWeek;
    },
  );
  const sessionByDay = {};
  sessions.forEach(function (session) {
    sessionByDay[session.dayOfWeek] = session.sessionType;
  });

  const days = [];
  const trainingDays = [];
  const recoveryDays = [];
  for (let day = 1; day <= 7; day += 1) {
    const type = sessionByDay[day];
    if (type === 'training') {
      trainingDays.push(WEEKDAY_LABELS[day - 1]);
    }
    if (type === 'active_recovery') {
      recoveryDays.push(WEEKDAY_LABELS[day - 1]);
    }
    days.push({
      day: day,
      label: WEEKDAY_LABELS[day - 1],
      mark: type === 'training' ? '训练' : type === 'active_recovery' ? '恢复' : '休息',
      kind: type || 'rest',
    });
  }

  let scheduleText = '本周未安排训练日，请以主动恢复为主。';
  if (trainingDays.length > 0) {
    scheduleText = '训练日：' + trainingDays.join('、');
    if (recoveryDays.length > 0) {
      scheduleText += '；主动恢复：' + recoveryDays.join('、');
    }
  }

  return {
    weekIndex: week.weekIndex,
    phaseLabel: PHASE_LABELS[week.phase] || '训练周',
    metaText:
      '目标 RPE ' +
      week.targetRpe +
      ' · 容量系数 ' +
      week.volumeFactor +
      ' · 共 ' +
      sessions.length +
      ' 次安排',
    days: days,
    scheduleText: scheduleText,
    sessions: sessions.map(function (session) {
      return formatSession(session);
    }),
    hasRpe: sessions.some(function (session) {
      const blocks = Array.isArray(session.blocks) ? session.blocks : [];
      const main = findBlock(blocks, 'main');
      const exercises = main && Array.isArray(main.exercises) ? main.exercises : [];
      return exercises.some(function (exercise) {
        return exercise.intensity && exercise.intensity.type === 'rpe';
      });
    }),
  };
}

function formatPlanHeader(plan) {
  const weeks = Array.isArray(plan.weeks) ? plan.weeks : [];
  const firstWeek = weeks.length > 0 ? weeks[0] : null;
  const firstWeekTrainingCount = firstWeek
    ? firstWeek.sessions.filter(function (session) {
        return session.sessionType === 'training';
      }).length
    : 0;
  const restrictionMeta =
    RESTRICTION_LEVEL_META[plan.restrictionLevel] || RESTRICTION_LEVEL_META.none;
  const generatorMeta = GENERATOR_META[plan.generator] || GENERATOR_META.rule_baseline;
  const executable = plan.executable !== false;
  const generationMeta = plan.generationMeta || {};

  return {
    goalLabel: GOAL_LABELS[plan.goal] || '训练计划',
    cycleText: (plan.goalCycleWeeks || weeks.length) + ' 周',
    badgeText: plan.status === 'superseded' ? '历史计划' : '当前计划',
    statusLabel: plan.status === 'superseded' ? '历史计划（已被新版本替代）' : '当前有效计划',
    generatorLabel: generatorMeta.label,
    generatorClass: generatorMeta.className,
    restrictionLevelLabel: restrictionMeta.label,
    restrictionLevelClass: restrictionMeta.className,
    executableLabel: executable ? '可直接执行' : '不可直接执行',
    executableClass: executable ? 'ok' : 'stale',
    staleNotice: executable ? '' : plan.staleNotice || '画像已更新，建议重新生成',
    summaryText: '共 ' + weeks.length + ' 周 · 首周 ' + firstWeekTrainingCount + ' 个训练日',
    rulesetVersion: plan.rulesetVersion || generationMeta.rulesetVersion || '—',
    planVersionText: 'v' + plan.version,
    profileVersionText: 'v' + plan.profileVersion,
    generatedAtText: formatDateTime(generationMeta.generatedAt || plan.createdAt),
    updatedAtText: formatDateTime(plan.updatedAt || plan.createdAt),
    planId: plan.id,
  };
}

function buildWeekTabs(weeks, activeIndex) {
  return (Array.isArray(weeks) ? weeks : []).map(function (week) {
    return {
      index: week.weekIndex,
      label: '第 ' + week.weekIndex + ' 周',
      phaseLabel: PHASE_LABELS[week.phase] || '训练周',
      active: week.weekIndex === activeIndex,
    };
  });
}

function formatRestrictions(restrictions) {
  return (Array.isArray(restrictions) ? restrictions : []).map(function (restriction, index) {
    const caps = [];
    if (typeof restriction.maxRpe === 'number') {
      caps.push('强度上限 RPE ' + restriction.maxRpe);
    }
    if (typeof restriction.maxHrPct === 'number') {
      caps.push('心率上限 ' + restriction.maxHrPct + '% HRmax');
    }
    return {
      key: restriction.code + '-' + index,
      code: restriction.code,
      message: restriction.message || '已按安全规则限制训练强度。',
      capText: caps.join(' · '),
      capParts: caps,
    };
  });
}

function formatExplanations(explanations) {
  return (Array.isArray(explanations) ? explanations : []).map(function (item, index) {
    return {
      key: item.code + '-' + index,
      code: item.code,
      text: item.text,
      sourceLabel: EXPLANATION_SOURCE_LABELS[item.source] || '计划依据',
    };
  });
}

module.exports = {
  DEFAULT_DISCLAIMER: DEFAULT_DISCLAIMER,
  INTENSITY_NOTE: INTENSITY_NOTE,
  GOAL_LABELS: GOAL_LABELS,
  PHASE_LABELS: PHASE_LABELS,
  WEEKDAY_LABELS: WEEKDAY_LABELS,
  formatDateTime: formatDateTime,
  formatDuration: formatDuration,
  formatIntensity: formatIntensity,
  formatRest: formatRest,
  formatExercise: formatExercise,
  formatSession: formatSession,
  formatWeek: formatWeek,
  formatPlanHeader: formatPlanHeader,
  buildWeekTabs: buildWeekTabs,
  formatRestrictions: formatRestrictions,
  formatExplanations: formatExplanations,
};
