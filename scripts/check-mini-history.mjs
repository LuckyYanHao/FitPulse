#!/usr/bin/env node
/**
 * 小程序训练历史运行时断言（无需微信开发者工具）：
 * 用最小 wx / Page 桩加载真实页面代码，断言分页、空态、错误重试与详情只读展示。
 * 说明：本脚本只做逻辑层断言，真机渲染仍需在微信开发者工具中验证。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const requireFromHere = createRequire(import.meta.url);

const HISTORY_PAGE = join(repoRoot, 'apps/mini/pages/history/history.js');
const DETAIL_PAGE = join(repoRoot, 'apps/mini/pages/history-detail/history-detail.js');

const requests = [];
let respond = () => ({ statusCode: 200, data: {} });
let capturedPage = null;
let assertionCount = 0;

globalThis.getApp = () => ({ globalData: { apiBaseUrl: 'http://localhost:3000' } });

globalThis.wx = {
  request(options) {
    // 登录态守卫在页面进入时校验 /auth/me；该探针不属于历史列表断言范围
    if (options.url.indexOf('/api/v1/auth/me') >= 0) {
      options.success({ statusCode: 200, data: { id: 'user-1', email: 'qa@example.com' } });
      return;
    }
    const record = {
      url: options.url,
      method: (options.method || 'GET').toUpperCase(),
    };
    requests.push(record);
    const result = respond(record);
    if (result && result.networkError) {
      options.fail({ errMsg: result.networkError });
      return;
    }
    options.success(result);
  },
  getStorageSync: (key) =>
    key === 'fitpulse:auth:access-token'
      ? 'access-token-stub'
      : key === 'fitpulse:auth:refresh-token'
        ? 'refresh-token-stub'
        : '11111111-1111-4111-8111-111111111111',
  setStorageSync() {},
  removeStorageSync() {},
  stopPullDownRefresh() {},
  showToast() {},
  showLoading() {},
  hideLoading() {},
  navigateTo() {},
  redirectTo() {},
  navigateBack() {},
  reLaunch() {},
  showModal() {},
};

globalThis.Page = (config) => {
  capturedPage = config;
};

function check(condition, message) {
  assertionCount += 1;
  assert.ok(condition, message);
}

function equal(actual, expected, message) {
  assertionCount += 1;
  assert.equal(actual, expected, message);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function setData(patch) {
  Object.keys(patch).forEach((key) => {
    const segments = key.split('.');
    let target = this.data;
    for (let index = 0; index < segments.length - 1; index += 1) {
      if (target[segments[index]] === null || typeof target[segments[index]] !== 'object') {
        target[segments[index]] = {};
      }
      target = target[segments[index]];
    }
    target[segments[segments.length - 1]] = patch[key];
  });
}

function createPage(modulePath) {
  delete requireFromHere.cache[requireFromHere.resolve(modulePath)];
  capturedPage = null;
  requireFromHere(modulePath);
  if (!capturedPage) {
    throw new Error('页面未调用 Page()：' + modulePath);
  }
  const instance = { data: clone(capturedPage.data), setData };
  Object.keys(capturedPage).forEach((key) => {
    if (typeof capturedPage[key] === 'function') {
      instance[key] = capturedPage[key];
    }
  });
  return instance;
}

function historyItem(overrides) {
  return Object.assign(
    {
      id: 'session-1',
      startedAt: '2026-12-20T02:00:00.000Z',
      endedAt: '2026-12-20T02:40:00.000Z',
      planId: 'plan-1',
      planVersion: 3,
      weekIndex: 2,
      dayOfWeek: 3,
      sessionTitle: '下肢力量',
      sessionType: 'training',
      status: 'completed',
      completionRate: 0.8,
      plannedSets: 10,
      completedSets: 8,
      durationSec: 2400,
      sessionRpe: 6,
      hasSafetyEvent: false,
      effectiveLevel: null,
      planSuperseded: false,
    },
    overrides,
  );
}

function historyPage(items, hasMore, nextCursor) {
  return {
    statusCode: 200,
    data: {
      items,
      limit: 20,
      hasMore,
      nextCursor,
      filters: { from: null, to: null, status: null },
      disclaimer: '本训练记录仅用于健身参考，不构成医疗诊断、治疗建议或用药指导。',
    },
  };
}

function detailSession() {
  return {
    id: 'session-1',
    status: 'aborted',
    planId: 'plan-1',
    planVersion: 3,
    profileVersion: 2,
    rulesetVersion: 'rules-v1',
    weekIndex: 2,
    dayOfWeek: 3,
    sessionTitle: '下肢力量',
    sessionType: 'training',
    plannedSets: 3,
    completedSets: 2,
    skippedSets: 1,
    completionRate: 0.67,
    startedAt: '2026-12-20T02:00:00.000Z',
    endedAt: '2026-12-20T02:30:00.000Z',
    durationSec: 1800,
    sessionRpe: 7,
    painScore: 8,
    painArea: 'chest',
    symptomCodes: ['chest_pain'],
    stopReason: 'red_flag',
    planSuperseded: true,
    sessionCompleted: false,
    effectiveLevel: 'L3',
    disclaimer: '本训练记录仅用于健身参考，不构成医疗诊断、治疗建议或用药指导。如有不适请就医。',
    exercises: [
      { exerciseIndex: 0, exerciseId: 'squat', name: '深蹲', sets: 2, restSec: 60 },
      { exerciseIndex: 1, exerciseId: 'plank', name: '平板支撑', sets: 1, restSec: 45 },
    ],
    sets: [
      {
        exerciseIndex: 0,
        exerciseId: 'squat',
        exerciseName: '深蹲',
        setIndex: 1,
        status: 'completed',
        actualReps: 10,
        actualLoadKg: 20,
        rpe: 6,
        recordedAt: '2026-12-20T02:10:00.000Z',
      },
      {
        exerciseIndex: 0,
        exerciseId: 'squat',
        exerciseName: '深蹲',
        setIndex: 2,
        status: 'skipped',
        skipReason: 'pain',
        recordedAt: '2026-12-20T02:20:00.000Z',
      },
      {
        exerciseIndex: 1,
        exerciseId: 'plank',
        exerciseName: '平板支撑',
        setIndex: 1,
        status: 'completed',
        actualDurationSec: 60,
        recordedAt: '2026-12-20T02:28:00.000Z',
      },
    ],
  };
}

async function runPaginationScenario() {
  requests.length = 0;
  const firstPage = historyPage(
    [historyItem(), historyItem({ id: 'session-2' })],
    true,
    'cursor-2',
  );
  const secondPage = historyPage([historyItem({ id: 'session-3' })], false, null);
  respond = () => firstPage;

  const page = createPage(HISTORY_PAGE);
  await page.onLoad();

  equal(page.data.status, 'list', '分页：首屏应进入列表态');
  equal(page.data.items.length, 2, '分页：首屏应渲染 2 条记录');
  equal(requests[0].method, 'GET', '分页：历史列表只允许 GET');
  check(requests[0].url.indexOf('/api/v1/training-sessions/history') >= 0, '分页：应请求历史接口');
  check(requests[0].url.indexOf('limit=20') >= 0, '分页：每页条数应为契约默认 20');
  check(requests[0].url.indexOf('cursor=') < 0, '分页：首屏不得携带游标');
  check(requests[0].url.indexOf('offset') < 0, '分页：禁止使用 offset 分页');
  equal(page.data.items[0].weekText, '第 2 周 · 周三', '分页：应展示计划周/训练日');
  equal(page.data.items[0].statusLabel, '已完成', '分页：状态文案应固定为「已完成」');
  equal(page.data.items[0].completionText, '80%', '分页：完成度应直接取服务端值');

  respond = () => secondPage;
  await page.onReachBottom();

  equal(page.data.items.length, 3, '分页：触底应追加下一页记录');
  check(requests[1].url.indexOf('cursor=cursor-2') >= 0, '分页：应使用服务端 nextCursor 续页');
  equal(page.data.hasMore, false, '分页：hasMore=false 应停止加载');
  equal(page.data.footerText, '没有更多了', '分页：末页应展示没有更多');

  respond = () => firstPage;
  await page.selectStatus({ currentTarget: { dataset: { value: 'completed' } } });
  const statusUrl = requests[requests.length - 1].url;
  check(statusUrl.indexOf('status=completed') >= 0, '筛选：应透传 status 查询参数');
  check(statusUrl.indexOf('cursor=') < 0, '筛选：切换筛选后应回到第一页');

  await page.selectRange({ currentTarget: { dataset: { value: '4w' } } });
  const rangeUrl = requests[requests.length - 1].url;
  check(rangeUrl.indexOf('from=') >= 0, '筛选：时间范围应透传 from');
  check(rangeUrl.indexOf('to=') >= 0, '筛选：时间范围应透传 to');
}

async function runEmptyScenario() {
  respond = () => historyPage([], false, null);
  const page = createPage(HISTORY_PAGE);
  await page.onLoad();

  equal(page.data.status, 'empty', '空态：无记录应进入空态');
  equal(page.data.emptyAction, 'plan', '空态：未筛选时应引导去训练');
  equal(page.data.emptyActionLabel, '去训练', '空态：按钮文案应为去训练');

  await page.selectStatus({ currentTarget: { dataset: { value: 'aborted' } } });
  equal(page.data.emptyAction, 'reset', '空态：筛选后无记录应引导重置筛选');
  equal(page.data.emptyTitle, '当前筛选下没有记录', '空态：筛选空态文案应区分场景');
}

async function runErrorScenario() {
  respond = () => ({
    statusCode: 503,
    data: {
      error: {
        code: 'RECORDING_UNAVAILABLE',
        message: '训练记录服务暂不可用，请稍后重试',
        requestId: 'req-503',
      },
    },
  });
  const page = createPage(HISTORY_PAGE);
  await page.onLoad();

  equal(page.data.status, 'error', '错误：503 应进入错误态');
  equal(page.data.errorTitle, '记录服务暂不可用', '错误：应按错误码给出标题');
  equal(page.data.errorMessage, '训练记录服务暂不可用，请稍后重试', '错误：应展示服务端文案');
  check(
    page.data.errorMetaText.indexOf('RECORDING_UNAVAILABLE') >= 0,
    '错误：应保留错误码便于定位',
  );

  respond = () => historyPage([historyItem()], false, null);
  await page.onRetry();
  equal(page.data.status, 'list', '错误：重试成功应恢复列表态');
  equal(page.data.items.length, 1, '错误：重试后应渲染记录');

  respond = () => ({ networkError: 'request:fail timeout' });
  const networkPage = createPage(HISTORY_PAGE);
  await networkPage.onLoad();
  equal(networkPage.data.errorCode, 'NETWORK_ERROR', '错误：网络失败应标记 NETWORK_ERROR');
  check(networkPage.data.errorHint.length > 0, '错误：网络失败应给出可执行提示');
}

async function runDetailScenario() {
  requests.length = 0;
  respond = () => ({ statusCode: 200, data: detailSession() });

  const page = createPage(DETAIL_PAGE);
  await page.onLoad({ id: 'session-1' });

  check(requests.length > 0, '详情：应发起读取请求');
  check(
    requests.every((item) => item.method === 'GET'),
    '详情：只读展示，禁止任何写请求',
  );
  check(
    requests[0].url.indexOf('/api/v1/training-sessions/session-1') >= 0,
    '详情：应复用 GET /training-sessions/{id}',
  );

  equal(page.data.detail.statusLabel, '因不适终止', '详情：状态文案应为「因不适终止」');
  equal(page.data.detail.completionText, '67%', '详情：完成度应取服务端 completionRate');
  equal(page.data.detail.planText, '旧计划 v3', '详情：旧计划应显式标注');
  equal(page.data.detail.setGroups.length, 2, '详情：组记录应按动作分组');
  equal(page.data.detail.setGroups[0].rows.length, 2, '详情：第一个动作应有 2 组记录');
  equal(page.data.detail.setGroups[0].rows[0].statusText, '完成', '详情：组状态应为完成');
  equal(page.data.detail.setGroups[0].rows[1].statusText, '跳过', '详情：组状态应为跳过');
  check(
    page.data.detail.setGroups[0].rows[0].detailText.indexOf('实际 10 次') >= 0,
    '详情：应展示实际次数',
  );
  equal(page.data.detail.safety.visible, true, '详情：应展示安全事件');
  equal(page.data.detail.safety.title, '本次因你上报不适而终止', '详情：安全事件标题固定');
  check(page.data.detail.safety.painText.indexOf('胸部') >= 0, '详情：应展示疼痛分值与部位');
  equal(page.data.detail.safety.symptomChips.length, 1, '详情：应展示已上报症状');
  equal(page.data.detail.safety.stopReasonText, '因红旗症状终止', '详情：应展示结束原因');
  equal(
    page.data.disclaimer,
    '本训练记录仅用于健身参考，不构成医疗诊断、治疗建议或用药指导。如有不适请就医。',
    '详情：应展示服务端免责声明',
  );

  respond = () => ({
    statusCode: 404,
    data: { error: { code: 'NOT_FOUND', message: '未找到可访问的训练会话', requestId: 'req-404' } },
  });
  const missingPage = createPage(DETAIL_PAGE);
  await missingPage.onLoad({ id: 'session-x' });
  equal(missingPage.data.errorTitle, '未找到该训练记录', '详情：404 应给出未找到提示');
  check(missingPage.data.error.length > 0, '详情：404 应展示错误文案');
}

const scenarios = [
  ['分页', runPaginationScenario],
  ['空态', runEmptyScenario],
  ['错误', runErrorScenario],
  ['详情', runDetailScenario],
];

for (const [name, scenario] of scenarios) {
  await scenario();
  console.info(`[check-mini-history] ${name}断言通过`);
}

console.info(
  `[check-mini-history] 校验通过：${scenarios.length} 个场景，${assertionCount} 项运行时断言通过`,
);
