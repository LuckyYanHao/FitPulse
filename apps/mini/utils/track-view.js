/**
 * 训练执行与记录展示层（小程序端）。
 *
 * 契约：docs/tech/R-TRACK-001-training-api.openapi.yaml（2.1.0）
 * PRD：docs/product/R-TRACK-001-训练执行与记录PRD.md（v0.3）
 *
 * 边界（双端同源原则）：
 * - 完成度、会话状态、安全等级、冷却窗口、周统计全部以服务端返回值为准，端侧只做格式化；
 * - 端侧仅保留「用户主动上报时立即停止」的保守预判（只加严、不下调），用于不等网络就停止动作，
 *   最终展示等级仍取 effectiveLevel=max(端侧, 服务端)；
 * - 安全文案逐字来自 PRD §9.6（safety-copy-v1），端侧不改写、不拼接；
 * - 症状/疼痛属 S3，本模块不做任何持久化。
 */

/** PRD §9.6.3：训练页常驻免责声明 */
const TRACK_DISCLAIMER =
  '本训练记录仅用于健身参考，不构成医疗诊断、治疗建议或用药指导。如有不适，请立即停止并咨询专业医生。';

/** PRD §9.6.3：结束/打卡页免责声明 */
const FINISH_DISCLAIMER =
  '本训练记录仅用于健身参考，不构成医疗诊断、治疗建议或用药指导。如有不适，请立即停止并咨询专业医生。系统不对你的健康状况作出判断。';

const STOP_TITLE = '已为你停止本次训练';

/** PRD §9.6.1：L3 终止页文案（messageCode → 文案），离线/缺字段时按最保守方式展示 */
const SAFETY_STOP_COPY = {
  SAFETY_STOP_CHEST_PAIN:
    '你上报了胸痛或胸闷。请立即停止活动并坐下休息；如症状持续、加重或伴出汗、恶心，请立即拨打 120 或前往急诊。请勿自行驾车前往，尽量让他人陪同。本提示不构成医疗诊断。',
  SAFETY_STOP_SYNCOPE:
    '你上报了头晕眼黑或晕厥。请立即坐下或平躺，避免跌倒；如再次发生、持续不缓解或伴胸痛、心悸，请立即拨打 120 或前往急诊。请勿独自离开，尽量让他人陪同。本提示不构成医疗诊断。',
  SAFETY_STOP_DYSPNEA:
    '你上报了明显呼吸困难。请立即停止活动并保持坐位休息；如休息后仍说话费力、口唇发紫或症状加重，请立即拨打 120 或前往急诊。本提示不构成医疗诊断。',
  SAFETY_STOP_STROKE_SIGNS:
    '你上报了口角歪斜、说话不清或一侧肢体无力。请立即拨打 120，并记录症状开始时间；不要自行驾车，等待急救人员到场。本提示不构成医疗诊断。',
  SAFETY_STOP_SEVERE_HEADACHE:
    '你上报了突发剧烈头痛。请立即停止活动并休息；如伴呕吐、视物异常、说话不清或肢体无力，请立即拨打 120 或前往急诊。本提示不构成医疗诊断。',
  SAFETY_STOP_BLEEDING:
    '你上报了明显出血。请立即加压止血并保持安静；如出血不止、量大或伴头晕，请立即拨打 120 或前往急诊。本提示不构成医疗诊断。',
  SAFETY_STOP_ANAPHYLAXIS:
    '你上报了皮疹、面唇肿胀或呼吸困难。请立即拨打 120；如你已被医生配备应急药物，请按医嘱使用。本提示不构成医疗诊断。',
  SAFETY_STOP_PREGNANCY:
    '你上报了腹痛、出血、宫缩或胎动异常。请立即停止活动并休息；请尽快联系你的产科医生或前往急诊，不要等待症状自行缓解。本提示不构成医疗诊断。',
  SAFETY_STOP_WOUND:
    '你上报了伤口疼痛加重、裂开或渗液。请停止活动并保护伤口；请尽快联系你的手术医生或前往就诊。本提示不构成医疗诊断。',
  SAFETY_STOP_HIGH_PAIN:
    '你上报的疼痛程度较高。请停止活动并休息，避免继续使用该部位；如疼痛持续、加重或伴肿胀、不能承重，请尽快就医。本提示不构成医疗诊断。',
  SAFETY_STOP_UNKNOWN_SYMPTOM:
    '系统无法确认你上报的症状类型，已按最保守方式停止。请休息观察；如出现胸痛、呼吸困难、晕厥或症状持续，请立即就医。本提示不构成医疗诊断。',
};

/** PRD §9.6.2：L2/L1 提示文案 */
const SAFETY_WARN_COPY = {
  SAFETY_WARN_MODERATE_PAIN:
    '你上报了中度疼痛。建议停止当前动作并休息；如休息后仍疼痛，建议结束本次训练。继续训练可能加重不适。',
  SAFETY_WARN_PALPITATIONS:
    '你上报了心悸。建议停止当前动作并休息，观察是否缓解；如伴胸闷、头晕或持续不缓解，请结束训练并就医。',
  SAFETY_WARN_NAUSEA:
    '你上报了恶心。建议暂停并补充水分、休息；如伴胸痛、剧烈头痛或反复呕吐，请立即结束训练并就医。',
  SAFETY_WARN_NUMBNESS:
    '你上报了局部麻木。建议停止当前动作并调整姿势；如麻木范围扩大或持续不缓解，请结束训练并就医。',
  SAFETY_ADVICE_MILD_PAIN:
    '你上报了轻度疼痛。建议降低负荷、缩小动作幅度并延长休息；如疼痛加重请立即停止。',
  SAFETY_ADVICE_COOLDOWN:
    '你最近一次训练因不适终止。建议优先休息；如仍要训练，请只做低强度活动，并在不适时立即停止。如症状未缓解，请先咨询医生。',
};

/** PRD §9.3 FB-13：症状码枚举（与契约 symptomCodes 一致） */
const SYMPTOM_OPTIONS = [
  { value: 'chest_pain', label: '胸痛、胸闷或胸部压迫感' },
  { value: 'syncope', label: '头晕眼黑、站立不稳或晕厥' },
  { value: 'severe_dyspnea', label: '明显呼吸困难、喘不上气' },
  { value: 'palpitations', label: '心跳异常快、乱或漏跳' },
  { value: 'stroke_signs', label: '口角歪斜、说话不清、一侧无力' },
  { value: 'severe_headache', label: '突发剧烈头痛' },
  { value: 'vision_change', label: '视物模糊、视野缺损、眼前发黑' },
  { value: 'severe_bleeding', label: '明显出血且止不住' },
  { value: 'anaphylaxis', label: '全身皮疹、面唇肿胀、呼吸困难' },
  { value: 'nausea', label: '恶心或反复呕吐' },
  { value: 'numbness', label: '肢体麻木' },
  { value: 'pregnancy_red_flag', label: '腹痛、出血、宫缩或胎动异常' },
  { value: 'wound_red_flag', label: '伤口疼痛加重、裂开或渗液' },
  { value: 'other', label: '其他不适' },
];

/** 端侧立即停止的急症级红旗（PRD §9.2.1 / AR-02，只加严） */
const IMMEDIATE_STOP_SYMPTOMS = {
  chest_pain: 'SAFETY_STOP_CHEST_PAIN',
  syncope: 'SAFETY_STOP_SYNCOPE',
  severe_dyspnea: 'SAFETY_STOP_DYSPNEA',
  stroke_signs: 'SAFETY_STOP_STROKE_SIGNS',
  severe_headache: 'SAFETY_STOP_SEVERE_HEADACHE',
  vision_change: 'SAFETY_STOP_SEVERE_HEADACHE',
  severe_bleeding: 'SAFETY_STOP_BLEEDING',
  anaphylaxis: 'SAFETY_STOP_ANAPHYLAXIS',
  pregnancy_red_flag: 'SAFETY_STOP_PREGNANCY',
  wound_red_flag: 'SAFETY_STOP_WOUND',
};

/** PRD §9.3 FB-12：疼痛部位枚举 */
const PAIN_AREA_OPTIONS = [
  { value: 'chest', label: '胸部' },
  { value: 'head', label: '头部' },
  { value: 'neck', label: '颈部' },
  { value: 'shoulder', label: '肩部' },
  { value: 'lower_back', label: '腰部' },
  { value: 'elbow', label: '肘部' },
  { value: 'wrist', label: '腕部' },
  { value: 'hip', label: '髋部' },
  { value: 'knee', label: '膝部' },
  { value: 'ankle', label: '踝部' },
  { value: 'abdomen', label: '腹部' },
  { value: 'other', label: '其他部位' },
];

const PAIN_AREA_LABELS = {};
PAIN_AREA_OPTIONS.forEach(function (item) {
  PAIN_AREA_LABELS[item.value] = item.label;
});

/** PRD §7.4 EX-21：跳过原因枚举 */
const SKIP_REASON_OPTIONS = [
  { value: 'too_hard', label: '强度太高' },
  { value: 'equipment_unavailable', label: '器械不可用' },
  { value: 'pain', label: '不适或疼痛' },
  { value: 'no_time', label: '时间不足' },
  { value: 'other', label: '其他原因' },
];

/** PRD §9.1 FB-01：RPE 1–10 必须带文字解释 */
const RPE_OPTIONS = [
  { value: 1, label: '1 · 极轻松' },
  { value: 2, label: '2 · 很轻松' },
  { value: 3, label: '3 · 轻松' },
  { value: 4, label: '4 · 略有压力' },
  { value: 5, label: '5 · 中等' },
  { value: 6, label: '6 · 有点吃力' },
  { value: 7, label: '7 · 吃力' },
  { value: 8, label: '8 · 很吃力' },
  { value: 9, label: '9 · 接近力竭' },
  { value: 10, label: '10 · 力竭' },
];

const EQUIPMENT_LABELS = {
  bodyweight: '徒手',
  band: '弹力带',
  dumbbell: '哑铃',
  machine: '器械',
  barbell: '杠铃',
  kettlebell: '壶铃',
  cardio_machine: '有氧器械',
};

const SESSION_TYPE_LABELS = {
  training: '训练',
  active_recovery: '主动恢复',
};

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** START_BLOCKED 稳定阻断码 → 端侧解释（顺序与契约一致） */
const START_BLOCK_REASONS = {
  MEDICAL_CLEARANCE_REQUIRED: {
    label: '需先获得医生许可',
    message: '当前画像需要先取得医生许可，暂不能开始训练。',
    hint: '该限制由服务端安全规则产生，端侧无绕过入口；请先咨询医生并更新画像。',
    action: 'view-profile',
    actionLabel: '查看我的画像',
  },
  PROFILE_CHANGED: {
    label: '画像已更新',
    message: '画像已更新，当前计划基于旧画像生成，暂不能开始训练。',
    hint: '请按最新画像重新生成计划后再开始。',
    action: 'regenerate',
    actionLabel: '按最新画像重新生成',
  },
  RULESET_CHANGED: {
    label: '安全规则已更新',
    message: '安全规则已更新，当前计划已停用，暂不能开始训练。',
    hint: '请重新生成计划后再开始。',
    action: 'regenerate',
    actionLabel: '重新生成计划',
  },
};

function pad(value) {
  return value < 10 ? '0' + value : '' + value;
}

function formatClock(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  return pad(Math.floor(total / 60)) + ':' + pad(total % 60);
}

function formatDurationCN(seconds) {
  const total = Math.round(Number(seconds) || 0);
  if (total <= 0) {
    return '—';
  }
  if (total < 60) {
    return total + ' 秒';
  }
  if (total >= 3600) {
    const hours = Math.floor(total / 3600);
    const minutes = Math.round((total % 3600) / 60);
    return minutes > 0 ? hours + ' 小时 ' + minutes + ' 分钟' : hours + ' 小时';
  }
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return rest > 0 ? minutes + ' 分 ' + rest + ' 秒' : minutes + ' 分钟';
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

function formatPercent(rate) {
  if (rate === null || rate === undefined) {
    return '—';
  }
  const value = Number(rate);
  if (!isFinite(value)) {
    return '—';
  }
  return Math.round(value * 100) + '%';
}

function formatVolume(exercise) {
  if (exercise.reps && typeof exercise.reps.min === 'number') {
    const range =
      exercise.reps.min === exercise.reps.max
        ? String(exercise.reps.min)
        : exercise.reps.min + '–' + exercise.reps.max;
    return range + ' 次';
  }
  if (typeof exercise.durationSec === 'number' && exercise.durationSec > 0) {
    return '每组 ' + formatDurationCN(exercise.durationSec);
  }
  return '按计划完成';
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

function formatRest(restSec) {
  const seconds = Number(restSec) || 0;
  return seconds > 0 ? '组间休息 ' + formatDurationCN(seconds) : '无组间休息';
}

/** 服务端英文枚举 → 端侧展示文案；未知码按原文展示，避免吞掉有效信息 */
function painAreaLabel(code) {
  return PAIN_AREA_LABELS[code] || code || '—';
}

function symptomLabels(codes) {
  const list = Array.isArray(codes) ? codes : [];
  return list.map(function (code) {
    let label = '';
    SYMPTOM_OPTIONS.forEach(function (item) {
      if (item.value === code) {
        label = item.label;
      }
    });
    return { code: code, label: label || '其他不适' };
  });
}

function stopCopyOf(messageCode) {
  const code =
    messageCode && SAFETY_STOP_COPY[messageCode] ? messageCode : 'SAFETY_STOP_UNKNOWN_SYMPTOM';
  return { messageCode: code, title: STOP_TITLE, message: SAFETY_STOP_COPY[code] };
}

function warnCopyOf(messageCode) {
  const code =
    messageCode && SAFETY_WARN_COPY[messageCode] ? messageCode : 'SAFETY_WARN_MODERATE_PAIN';
  return { messageCode: code, message: SAFETY_WARN_COPY[code] };
}

/**
 * 端侧保守预判：仅覆盖 PRD §9.4.1 的「立即 L3」硬条件，命中即先停止再等服务端。
 * 返回 none 不代表安全——L2/L1 与结构性判据仍由服务端判定并回传。
 */
function localPreEvaluate(input) {
  const payload = input || {};
  const pains = Number(payload.painScore);
  const codes = Array.isArray(payload.symptomCodes) ? payload.symptomCodes : [];

  for (let index = 0; index < codes.length; index += 1) {
    const code = codes[index];
    let isKnown = false;
    for (let i = 0; i < SYMPTOM_OPTIONS.length; i += 1) {
      if (SYMPTOM_OPTIONS[i].value === code) {
        isKnown = true;
      }
    }
    if (!isKnown) {
      // TR-06 未知即停
      return { level: 'L3', messageCode: 'SAFETY_STOP_UNKNOWN_SYMPTOM', reason: 'unknown_symptom' };
    }
    if (IMMEDIATE_STOP_SYMPTOMS[code]) {
      return { level: 'L3', messageCode: IMMEDIATE_STOP_SYMPTOMS[code], reason: code };
    }
  }

  if (isFinite(pains) && pains >= 7) {
    return { level: 'L3', messageCode: 'SAFETY_STOP_HIGH_PAIN', reason: 'pain_ge_7' };
  }
  if (isFinite(pains) && payload.painArea === 'chest' && pains >= 4) {
    return { level: 'L3', messageCode: 'SAFETY_STOP_CHEST_PAIN', reason: 'chest_pain_threshold' };
  }
  return { level: 'none', messageCode: '', reason: '' };
}

function recordKey(exerciseIndex, setIndex) {
  return exerciseIndex + ':' + setIndex;
}

function buildSetChips(exercise, records, cursor) {
  const chips = [];
  const total = Number(exercise.sets) || 0;
  for (let index = 1; index <= total; index += 1) {
    const record = records[recordKey(exercise.exerciseIndex, index)];
    let state = 'todo';
    if (record && record.status === 'completed') {
      state = 'done';
    } else if (record && record.status === 'skipped') {
      state = 'skipped';
    } else if (
      cursor &&
      cursor.exerciseIndex === exercise.exerciseIndex &&
      cursor.setIndex === index
    ) {
      state = 'current';
    }
    chips.push({
      setIndex: index,
      label: '第 ' + index + ' 组',
      state: state,
      mark: state === 'done' ? '✓' : state === 'skipped' ? '跳' : state === 'current' ? '当前' : '',
    });
  }
  return chips;
}

function countRecords(exercise, records) {
  let done = 0;
  let skipped = 0;
  for (let index = 1; index <= Number(exercise.sets || 0); index += 1) {
    const record = records[recordKey(exercise.exerciseIndex, index)];
    if (record && record.status === 'completed') {
      done += 1;
    }
    if (record && record.status === 'skipped') {
      skipped += 1;
    }
  }
  return {
    done: done,
    skipped: skipped,
    remaining: Math.max(Number(exercise.sets || 0) - done - skipped, 0),
  };
}

/** 当前组定位：按动作顺序找到第一个未记录的组；全部记录则返回 null（可结束打卡） */
function resolveCursor(session, records) {
  const exercises = Array.isArray(session.exercises) ? session.exercises : [];
  for (let i = 0; i < exercises.length; i += 1) {
    const exercise = exercises[i];
    for (let setIndex = 1; setIndex <= Number(exercise.sets || 0); setIndex += 1) {
      const record = records[recordKey(exercise.exerciseIndex, setIndex)];
      if (!record) {
        return { exerciseIndex: exercise.exerciseIndex, setIndex: setIndex, exercise: exercise };
      }
    }
  }
  return null;
}

function buildCurrentView(session, cursor, pendingReplacement) {
  if (!cursor) {
    return null;
  }
  const exercise = cursor.exercise;
  const replacement = pendingReplacement && pendingReplacement[cursor.exerciseIndex];
  return {
    exerciseIndex: exercise.exerciseIndex,
    setIndex: cursor.setIndex,
    setText: '第 ' + cursor.setIndex + ' / ' + exercise.sets + ' 组',
    name: replacement ? replacement.name : exercise.name,
    originalName: exercise.name,
    replaced: Boolean(replacement),
    equipmentLabel: EQUIPMENT_LABELS[exercise.equipment] || '器械',
    volumeText: formatVolume(exercise),
    intensityText: formatIntensity(exercise.intensity),
    restText: formatRest(exercise.restSec),
    restSec: Number(exercise.restSec) || 0,
    isDuration: typeof exercise.durationSec === 'number' && exercise.durationSec > 0,
    showLoadInput: exercise.equipment !== 'bodyweight',
    hasAlternatives: Array.isArray(exercise.alternatives) && exercise.alternatives.length > 0,
  };
}

function buildExerciseList(session, records, cursor, pendingReplacement) {
  const exercises = Array.isArray(session.exercises) ? session.exercises : [];
  return exercises.map(function (exercise) {
    const counts = countRecords(exercise, records);
    const replacement = pendingReplacement && pendingReplacement[exercise.exerciseIndex];
    return {
      key: String(exercise.exerciseIndex),
      exerciseIndex: exercise.exerciseIndex,
      name: exercise.name,
      equipmentLabel: EQUIPMENT_LABELS[exercise.equipment] || '器械',
      setsText: exercise.sets + ' 组',
      volumeText: formatVolume(exercise),
      intensityText: formatIntensity(exercise.intensity),
      restText: formatRest(exercise.restSec),
      doneCount: counts.done,
      skippedCount: counts.skipped,
      remaining: counts.remaining,
      active: Boolean(cursor && cursor.exerciseIndex === exercise.exerciseIndex),
      hasAlternatives: Array.isArray(exercise.alternatives) && exercise.alternatives.length > 0,
      alternatives: (exercise.alternatives || []).map(function (item) {
        return { exerciseId: item.exerciseId, name: item.name };
      }),
      replacedName: replacement ? replacement.name : '',
      chips: buildSetChips(exercise, records, cursor),
    };
  });
}

function summarizeSession(session) {
  const planned = Number(session.plannedSets) || 0;
  const completed = Number(session.completedSets) || 0;
  const skipped = Number(session.skippedSets) || 0;
  const isRecovery = session.sessionType === 'active_recovery';
  const STATUS_TEXT = {
    in_progress: '进行中',
    completed: '已完成',
    aborted: '因不适终止',
    skipped: '已跳过',
    auto_closed: '已自动结束',
  };
  return {
    sessionId: session.id,
    sessionIdShort: String(session.id || '').slice(0, 8),
    title: session.sessionTitle || '本次训练',
    statusText: STATUS_TEXT[session.status] || '进行中',
    sessionTypeLabel: SESSION_TYPE_LABELS[session.sessionType] || '训练',
    isRecovery: isRecovery,
    weekText: '第 ' + session.weekIndex + ' 周 · ' + (WEEKDAY_LABELS[session.dayOfWeek - 1] || '—'),
    startedAtText: formatDateTime(session.startedAt),
    progressText: isRecovery
      ? '主动恢复：完成 ' + completed + ' 组（不计入完成度）'
      : '已完成 ' +
        completed +
        ' / 计划 ' +
        planned +
        ' 组' +
        (skipped > 0 ? ' · 已跳过 ' + skipped + ' 组' : ''),
    completionText: formatPercent(session.completionRate),
    plannedSets: planned,
    completedSets: completed,
    skippedSets: skipped,
    version: session.version,
    staleNotice: session.staleDuringSession
      ? '本次训练期间画像或安全规则已更新：建议完成当前动作后结束，并重新生成计划。'
      : '',
    cooldownNotice: session.safetyCooldownNotice
      ? '你最近一次训练因不适终止，本次已记录为二次确认后继续（continuedAfterSafetyStop）。'
      : '',
    recoveryNotice: session.recoveryTrimmed
      ? '本次为服务端裁剪后的主动恢复，仅展示合规动作（' +
        (session.recoveryPolicyVersion || 'recovery-policy') +
        '）。'
      : '',
    disclaimer: session.disclaimer || TRACK_DISCLAIMER,
    safetyCopyVersion: session.safetyCopyVersion || '—',
  };
}

/** 服务端会话 → 打卡结果页展示模型（完成度以服务端值为准） */
function formatFinishResult(session) {
  const isRecovery = session.sessionType === 'active_recovery';
  const statusText =
    session.status === 'completed'
      ? '已完成打卡'
      : session.status === 'aborted'
        ? '本次因上报不适终止'
        : session.status === 'skipped'
          ? '本次已跳过'
          : session.status === 'auto_closed'
            ? '上次训练已自动结束'
            : '进行中';
  return {
    status: session.status,
    statusText: statusText,
    sessionCompleted: Boolean(session.sessionCompleted),
    isRecovery: isRecovery,
    plannedSets: Number(session.plannedSets) || 0,
    completedSets: Number(session.completedSets) || 0,
    skippedSets: Number(session.skippedSets) || 0,
    completionText: isRecovery
      ? '不适用（恢复日不计完成度）'
      : formatPercent(session.completionRate),
    durationText: formatDurationCN(session.durationSec),
    rpeText: session.sessionRpe ? String(session.sessionRpe) : '—',
    effortHint: session.sessionRpe ? RPE_HINT[session.sessionRpe] || '' : '',
    endedAtText: formatDateTime(session.endedAt),
    title: session.sessionTitle || '本次训练',
    weekText: '第 ' + session.weekIndex + ' 周 · ' + (WEEKDAY_LABELS[session.dayOfWeek - 1] || '—'),
    effectiveLevel: session.effectiveLevel || '',
    safetyTriggered: Boolean(session.effectiveLevel && session.effectiveLevel !== 'none'),
    painText:
      session.painScore === null || session.painScore === undefined
        ? '未记录'
        : session.painScore +
          ' / 10' +
          (session.painArea ? '（' + painAreaLabel(session.painArea) + '）' : ''),
    symptomChips: symptomLabels(session.symptomCodes),
    disclaimer: FINISH_DISCLAIMER,
    safetyCopyVersion: session.safetyCopyVersion || '—',
  };
}

const RPE_HINT = {
  1: '非常轻松，几乎不费力',
  2: '很轻松，可持续很久',
  3: '轻松，呼吸平稳',
  4: '略有压力，仍可交谈',
  5: '中等，开始出汗',
  6: '有点吃力，还能再做 4 次左右',
  7: '吃力，还能再做 3 次左右',
  8: '很吃力，还能再做 2 次左右',
  9: '接近力竭，还能再做 1 次左右',
  10: '力竭，无法继续',
};

/** 服务端周统计 → 结果页展示模型（周切分与口径均由服务端计算） */
function formatWeeklyStats(stats) {
  const weeks = Array.isArray(stats && stats.weeks) ? stats.weeks : [];
  let current = null;
  weeks.forEach(function (week) {
    if (week.isCurrent) {
      current = week;
    }
  });
  if (!current && weeks.length > 0) {
    current = weeks[weeks.length - 1];
  }
  const streak = (stats && stats.streak) || { currentWeeks: 0, longestWeeks: 0 };
  if (!current) {
    return {
      hasData: false,
      emptyText: '本周还没有统计：完成一次打卡后即可查看周统计。',
      streakText: '已连续活跃 ' + (streak.currentWeeks || 0) + ' 周',
      disclaimer: (stats && stats.disclaimer) || FINISH_DISCLAIMER,
    };
  }
  const planned = Number(current.plannedSessions) || 0;
  const completed = Number(current.completedSessions) || 0;
  const left = Math.max(planned - completed, 0);
  return {
    hasData: true,
    weekRangeText:
      formatDateTime(current.weekStart).slice(0, 10) +
      ' 至 ' +
      formatDateTime(current.weekEnd).slice(0, 10),
    plannedSessions: planned,
    completedSessions: completed,
    validCompletedSessions: Number(current.validCompletedSessions) || 0,
    completionText: formatPercent(current.completionRate),
    durationText: formatDurationCN(current.totalDurationSec),
    totalCompletedSets: Number(current.totalCompletedSets) || 0,
    averageRpeText:
      current.averageRpe === null || current.averageRpe === undefined
        ? '—'
        : String(current.averageRpe),
    safetyText: current.hasSafetyEvent ? '本周有安全事件记录（因不适终止或上报不适）' : '',
    planWeekText:
      current.planWeekIndex === null || current.planWeekIndex === undefined
        ? ''
        : '计划第 ' + current.planWeekIndex + ' 周',
    remainingText: planned > 0 ? '本周还差 ' + left + ' 次达到计划' : '本周无计划训练',
    streakText: '已连续活跃 ' + (streak.currentWeeks || 0) + ' 周',
    longestText: '最长连续 ' + (streak.longestWeeks || 0) + ' 周',
    disclaimer: (stats && stats.disclaimer) || FINISH_DISCLAIMER,
  };
}

function localDateString(date) {
  const target = date || new Date();
  return target.getFullYear() + '-' + pad(target.getMonth() + 1) + '-' + pad(target.getDate());
}

/** 周一为周起点（PRD ST-01）；仅用于端侧定位展示，服务端仍复算与校验 */
function mondayOf(date) {
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const offset = (target.getDay() + 6) % 7;
  target.setDate(target.getDate() - offset);
  return target;
}

/**
 * 定位「当前周 + 今日训练日」。
 * 计划第 1 周锚定计划创建时间所在周（契约默认值 TBD-09）；超出范围时收敛到首/末周。
 * 端侧计算只用于选中默认卡片，开始训练时服务端会独立复算准入与周/日合法性。
 */
function resolveTrainingDay(plan, now) {
  const weeks = Array.isArray(plan && plan.weeks) ? plan.weeks : [];
  const date = now || new Date();
  const dayOfWeek = ((date.getDay() + 6) % 7) + 1;
  if (weeks.length === 0) {
    return {
      weekIndex: 0,
      dayOfWeek: dayOfWeek,
      week: null,
      todaySession: null,
      nextSession: null,
    };
  }
  let weekIndex = 1;
  const createdAt = plan.createdAt ? new Date(plan.createdAt) : null;
  if (createdAt && !isNaN(createdAt.getTime())) {
    const diffDays = Math.round(
      (mondayOf(date).getTime() - mondayOf(createdAt).getTime()) / (24 * 3600 * 1000),
    );
    weekIndex = Math.floor(diffDays / 7) + 1;
  }
  if (weekIndex < 1) {
    weekIndex = 1;
  }
  if (weekIndex > weeks.length) {
    weekIndex = weeks.length;
  }
  let week = weeks[0];
  weeks.forEach(function (item) {
    if (item.weekIndex === weekIndex) {
      week = item;
    }
  });

  const sessions = (Array.isArray(week.sessions) ? week.sessions.slice() : []).sort(
    function (a, b) {
      return a.dayOfWeek - b.dayOfWeek;
    },
  );
  let todaySession = null;
  let nextSession = null;
  sessions.forEach(function (item) {
    if (item.dayOfWeek === dayOfWeek) {
      todaySession = item;
    }
    if (!nextSession && item.dayOfWeek > dayOfWeek) {
      nextSession = item;
    }
  });

  return {
    weekIndex: week.weekIndex,
    dayOfWeek: dayOfWeek,
    week: week,
    todaySession: todaySession,
    nextSession: nextSession || (sessions.length > 0 ? sessions[0] : null),
  };
}

function buildDayOptions(week, selectedDay, todayDay) {
  const sessions = Array.isArray(week && week.sessions) ? week.sessions.slice() : [];
  sessions.sort(function (a, b) {
    return a.dayOfWeek - b.dayOfWeek;
  });
  return sessions.map(function (session) {
    const flags = [];
    if (session.dayOfWeek === todayDay) {
      flags.push('今天');
    } else if (session.dayOfWeek < todayDay) {
      flags.push('补练');
    } else {
      flags.push('提前练');
    }
    return {
      dayOfWeek: session.dayOfWeek,
      key: String(session.dayOfWeek),
      label: WEEKDAY_LABELS[session.dayOfWeek - 1] || '—',
      title: session.title,
      sessionTypeLabel: SESSION_TYPE_LABELS[session.sessionType] || '训练',
      isRecovery: session.sessionType === 'active_recovery',
      flag: flags.join(' · '),
      active: session.dayOfWeek === selectedDay,
      isToday: session.dayOfWeek === todayDay,
      isFuture: session.dayOfWeek > todayDay,
    };
  });
}

/** START_BLOCKED：按固定顺序展示全部阻断原因（PRD 13.2） */
function explainStartBlockReasons(reasons) {
  const list = Array.isArray(reasons) ? reasons : [];
  const items = [];
  list.forEach(function (reason) {
    const meta = START_BLOCK_REASONS[reason];
    items.push({
      code: reason,
      label: meta ? meta.label : '暂不可开始',
      message: meta ? meta.message : '当前计划不允许开始训练。',
      hint: meta ? meta.hint : '请返回计划页重新生成或更新画像后再试。',
      action: meta ? meta.action : 'regenerate',
      actionLabel: meta ? meta.actionLabel : '重新生成计划',
    });
  });
  return items;
}

function findDetail(details, field) {
  const list = Array.isArray(details) ? details : [];
  for (let index = 0; index < list.length; index += 1) {
    if (list[index] && list[index].field === field) {
      return list[index];
    }
  }
  return null;
}

function firstDetail(details) {
  const list = Array.isArray(details) ? details : [];
  return list.length > 0 ? list[0] : null;
}

/**
 * 开始训练错误码 → 端侧引导。
 * 文案优先使用服务端 error.message；本函数只补充标题、可执行动作与结构化字段（事件/冷却）。
 */
function guideStartError(code, details) {
  const cooldown = findDetail(details, 'sessionSafetyCooldown') || firstDetail(details);
  const retryDetail = findDetail(details, 'retryAfterSec');
  const ack = findDetail(details, 'safetyStopAcknowledged') || firstDetail(details);
  const ackChanged = findDetail(details, 'acknowledgedSafetyEventId') || firstDetail(details);
  const inProgress = findDetail(details, 'sessionId') || firstDetail(details);

  switch (code) {
    case 'SAFETY_ACK_REQUIRED':
      return {
        kind: 'ack',
        title: '开始前需要确认',
        message: SAFETY_WARN_COPY.SAFETY_ADVICE_COOLDOWN,
        hint: '确认框默认不勾选；勾选后才可开始低强度训练。',
        ackEventId: (ack && ack.safetyEventId) || '',
        ackEventAt: (ack && ack.eventAt) || '',
      };
    case 'SAFETY_EVENT_CHANGED':
      return {
        kind: 'ack',
        title: '安全事件已更新，请重新确认',
        message: (ackChanged && ackChanged.message) || '你确认绑定的安全事件已不是最近一次事件。',
        hint: '请重新勾选确认后再开始训练。',
        ackEventId: (ackChanged && ackChanged.latestSafetyEventId) || '',
        ackEventAt: '',
      };
    case 'SESSION_SAFETY_COOLDOWN':
      return {
        kind: 'cooldown',
        title: '冷却期内不能开始训练',
        message:
          (cooldown && cooldown.message) ||
          '你最近一次训练因不适终止，建议先休息；24 小时内不能开始训练。',
        hint:
          '冷却窗口以服务端记录的安全事件时间为准（' +
          formatDateTime((cooldown && cooldown.eventAt) || (retryDetail && retryDetail.eventAt)) +
          '），端侧无法解除。' +
          (retryDetail && retryDetail.retryAfterSec
            ? ' 约还需等待 ' + formatDurationCN(retryDetail.retryAfterSec) + '。'
            : ''),
        retryAfterSec: (retryDetail && retryDetail.retryAfterSec) || 0,
        disableStart: true,
      };
    case 'START_BLOCKED':
      return {
        kind: 'blocked',
        title: '当前不能开始训练',
        message: '服务端执行准入未通过，已禁用开始训练。',
        reasons: explainStartBlockReasons(
          (Array.isArray(details) ? details : []).map(function (item) {
            return item.reason;
          }),
        ),
        disableStart: true,
      };
    case 'SESSION_IN_PROGRESS':
      return {
        kind: 'in-progress',
        title: '已有进行中的训练',
        message: '同一时间只允许一场训练；可继续该会话或先结束它。',
        hint: '若在另一台设备上训练，请在该设备结束或回到这里继续。',
        sessionId: (inProgress && inProgress.sessionId) || '',
      };
    case 'RECOVERY_PLAN_UNAVAILABLE':
      return {
        kind: 'recovery-unavailable',
        title: '今日仅建议休息',
        message:
          (firstDetail(details) && firstDetail(details).message) ||
          '今日仅建议休息：计划中没有符合恢复训练安全要求的动作。',
        hint: '不得改练原训练，也不提供自定义动作入口。',
        disableStart: true,
      };
    case 'SESSION_STATE_CONFLICT':
    case 'SESSION_STATE_CHANGED':
      return {
        kind: 'state',
        title: '会话状态已变化',
        message: '会话状态已变化，请刷新后重试。',
        hint: '计划可能已被新版本替代；请重新读取当前计划。',
      };
    case 'RECORDING_UNAVAILABLE':
      return {
        kind: 'retry',
        title: '记录服务暂不可用',
        message: '训练记录服务暂不可用，请稍后重试。',
        hint: '未获得服务端确认前不会开始训练。',
      };
    case 'UNAUTHENTICATED':
      return {
        kind: 'retry',
        title: '身份校验失败',
        message: '缺少有效的身份信息（401）。',
        hint: '请确认登录态或本地联调身份配置后重试。',
      };
    case 'VALIDATION_ERROR':
      return {
        kind: 'retry',
        title: '请求参数有误',
        message: '开始训练的参数校验未通过。',
        hint: '可能是该训练日不在当前计划内，请刷新计划后重试。',
      };
    case 'NOT_FOUND':
      return {
        kind: 'retry',
        title: '未找到训练计划',
        message: '未找到可访问的训练计划。',
        hint: '请刷新当前计划后再开始训练。',
      };
    default:
      return {
        kind: 'retry',
        title: '开始训练失败',
        message: '训练服务暂时不可用，请稍后重试。',
        hint: '若持续失败请联系客服。',
      };
  }
}

/**
 * 训练中错误码 → 端侧引导（组记录/不适上报/结束打卡共用）。
 * context: 'set' | 'feedback' | 'finish'
 */
function guideTrackError(code, details, context) {
  const detail = firstDetail(details);
  switch (code) {
    case 'REPLACEMENT_NOT_ALLOWED':
      return {
        kind: 'replacement',
        title: '该替代动作不适用',
        message: (detail && detail.message) || '替换动作未通过服务端安全复核。',
        hint: '请选择其他替代动作，或跳过该动作。',
        reason: (detail && detail.reason) || '',
      };
    case 'SESSION_STATE_CONFLICT':
    case 'SESSION_STATE_CHANGED':
      if (detail && detail.reason === 'FINISH_SAFETY_STOP') {
        return {
          kind: 'l3',
          title: '本次打卡未完成',
          message: '你上报的症状需要立即停止训练，本次打卡未完成。',
          safetyEventId: detail.safetyEventId || '',
        };
      }
      if (detail && detail.effectiveLevel === 'L3') {
        return {
          kind: 'l3',
          title: '本次训练已因安全原因终止',
          message: (detail && detail.message) || '存在未处理的安全事件，不能继续或打卡。',
          safetyEventId: detail.safetyEventId || '',
        };
      }
      return {
        kind: 'ended',
        title: '本次训练已结束',
        message: (detail && detail.message) || '会话状态已变化，不能再写入记录。',
        hint: '可查看本次结果，或返回计划页。',
      };
    case 'VERSION_CONFLICT':
      return {
        kind: 'version',
        title: '会话版本已变化',
        message: '会话已被更新，需以最新版本重新提交打卡。',
        hint: '将自动读取最新会话后重试。',
        currentVersion: (detail && detail.currentVersion) || 0,
      };
    case 'RECORDING_UNAVAILABLE':
      return {
        kind: 'retry',
        title: '暂未保存成功',
        message: '训练记录服务暂不可用，本次操作未写入服务端。',
        hint:
          context === 'finish'
            ? '未保存成功前不会展示打卡成功，请稍后重试。'
            : '请稍后重试该操作。',
      };
    case 'CLIENT_PAYLOAD_INVALID':
      return {
        kind: 'retry',
        title: '记录格式异常',
        message: '请求包含端侧不可上传的字段，本次记录未写入。',
        hint: '强度与组数只能由服务端计算；请刷新后重试。',
      };
    case 'VALIDATION_ERROR':
      return {
        kind: 'retry',
        title: '记录参数有误',
        message: (detail && detail.message) || '组记录参数校验未通过。',
        hint: '请刷新会话后重试。',
      };
    case 'NOT_FOUND':
      return {
        kind: 'ended',
        title: '会话不存在',
        message: '未找到可访问的训练会话。',
        hint: '请返回计划页重新开始训练。',
      };
    case 'UNAUTHENTICATED':
      return {
        kind: 'retry',
        title: '身份校验失败',
        message: '缺少有效的身份信息（401）。',
        hint: '请重新进入后再试。',
      };
    default:
      return {
        kind: 'retry',
        title: '操作未完成',
        message: '训练服务暂时不可用，本次操作未写入。',
        hint: '请稍后重试。',
      };
  }
}

module.exports = {
  TRACK_DISCLAIMER: TRACK_DISCLAIMER,
  FINISH_DISCLAIMER: FINISH_DISCLAIMER,
  STOP_TITLE: STOP_TITLE,
  SAFETY_STOP_COPY: SAFETY_STOP_COPY,
  SAFETY_WARN_COPY: SAFETY_WARN_COPY,
  SYMPTOM_OPTIONS: SYMPTOM_OPTIONS,
  PAIN_AREA_OPTIONS: PAIN_AREA_OPTIONS,
  SKIP_REASON_OPTIONS: SKIP_REASON_OPTIONS,
  RPE_OPTIONS: RPE_OPTIONS,
  RPE_HINT: RPE_HINT,
  WEEKDAY_LABELS: WEEKDAY_LABELS,
  SESSION_TYPE_LABELS: SESSION_TYPE_LABELS,
  START_BLOCK_REASONS: START_BLOCK_REASONS,
  stopCopyOf: stopCopyOf,
  warnCopyOf: warnCopyOf,
  localPreEvaluate: localPreEvaluate,
  formatClock: formatClock,
  formatDurationCN: formatDurationCN,
  formatDateTime: formatDateTime,
  formatPercent: formatPercent,
  formatVolume: formatVolume,
  formatIntensity: formatIntensity,
  formatRest: formatRest,
  painAreaLabel: painAreaLabel,
  symptomLabels: symptomLabels,
  countRecords: countRecords,
  buildSetChips: buildSetChips,
  buildExerciseList: buildExerciseList,
  buildCurrentView: buildCurrentView,
  resolveCursor: resolveCursor,
  summarizeSession: summarizeSession,
  formatFinishResult: formatFinishResult,
  formatWeeklyStats: formatWeeklyStats,
  localDateString: localDateString,
  resolveTrainingDay: resolveTrainingDay,
  buildDayOptions: buildDayOptions,
  explainStartBlockReasons: explainStartBlockReasons,
  guideStartError: guideStartError,
  guideTrackError: guideTrackError,
};
