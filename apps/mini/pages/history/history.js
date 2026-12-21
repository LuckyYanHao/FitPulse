const api = require('../../utils/request');
const historyView = require('../../utils/history-view');
const auth = require('../../utils/auth');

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

Page({
  data: {
    status: 'loading',
    items: [],
    hasMore: false,
    loadingMore: false,
    moreError: false,
    footerText: '',
    statusFilters: historyView.formatFilterOptions(historyView.STATUS_FILTERS, ''),
    rangeFilters: historyView.formatFilterOptions(historyView.RANGE_FILTERS, 'all'),
    statusValue: '',
    rangeValue: 'all',
    emptyTitle: '还没有训练记录',
    emptyText: '完成一次训练并打卡后，会在这里按时间倒序展示。',
    emptyActionLabel: '去训练',
    emptyAction: 'plan',
    errorTitle: '',
    errorMessage: '',
    errorHint: '',
    errorMetaText: '',
    errorCode: '',
    disclaimer: '',
  },

  onLoad() {
    if (!auth.guardPage()) {
      return;
    }
    this.window = historyView.buildRangeWindow('all');
    this.nextCursor = '';
    this.requesting = false;
    return this.reload();
  },

  /** 下拉刷新：从第一页重新读取，游标与窗口一并重置 */
  onPullDownRefresh() {
    return this.reload().then(
      function () {
        wx.stopPullDownRefresh();
      },
      function () {
        wx.stopPullDownRefresh();
      },
    );
  },

  /** 触底加载更多：只使用服务端返回的 nextCursor（HI-01） */
  onReachBottom() {
    if (!this.data.hasMore || this.data.loadingMore || this.requesting) {
      return Promise.resolve();
    }
    return this.loadMore();
  },

  reload() {
    this.nextCursor = '';
    return this.fetchPage(false, '');
  },

  loadMore() {
    if (!this.nextCursor) {
      return Promise.resolve();
    }
    return this.fetchPage(true, this.nextCursor);
  },

  retryLoadMore() {
    if (!this.nextCursor) {
      return Promise.resolve();
    }
    this.setData({ moreError: false });
    return this.loadMore();
  },

  /**
   * 读取一页历史。
   * - 首屏/刷新：替换列表；加载更多：追加，并用服务端 hasMore/nextCursor 决定是否继续；
   * - 失败时不伪造数据：首屏进入错误态，加载更多保留已有条目并给出可点重试的页脚。
   */
  fetchPage(append, cursor) {
    const page = this;
    // 令牌用于丢弃过期响应：切换筛选/下拉刷新时以最后一次请求为准
    const token = (this.requestToken || 0) + 1;
    this.requestToken = token;
    this.requesting = true;
    this.setData(
      append
        ? { loadingMore: true, moreError: false, footerText: '正在加载…' }
        : { status: 'loading', errorCode: '', errorMetaText: '' },
    );

    const query = {
      limit: historyView.PAGE_LIMIT,
      cursor: cursor,
      from: this.window.from,
      to: this.window.to,
      status: this.data.statusValue,
    };

    return api
      .getTrainingHistory(query)
      .then(function (res) {
        if (page.requestToken !== token) {
          return;
        }
        if (res.statusCode === 200 && res.data) {
          page.applyPage(res.data, append);
          return;
        }
        page.handleFailure(res, append);
      })
      .catch(function (error) {
        if (page.requestToken !== token) {
          return;
        }
        page.handleNetworkError(error, append);
      })
      .then(function () {
        if (page.requestToken !== token) {
          return;
        }
        page.requesting = false;
        page.setData({ loadingMore: false });
      });
  },

  applyPage(body, append) {
    const page = historyView.formatHistoryPage(body);
    const items = append ? this.data.items.concat(page.items) : page.items;
    this.nextCursor = page.hasMore ? page.nextCursor : '';
    this.setData({
      status: items.length > 0 ? 'list' : 'empty',
      items: items,
      hasMore: page.hasMore,
      moreError: false,
      footerText: page.hasMore ? '上拉加载更多' : items.length > 0 ? '没有更多了' : '',
      disclaimer: page.disclaimer,
      emptyTitle: this.hasActiveFilter() ? '当前筛选下没有记录' : '还没有训练记录',
      emptyText: this.hasActiveFilter()
        ? '可以换一个时间范围或状态筛选，也可以去完成一次训练。'
        : '完成一次训练并打卡后，会在这里按时间倒序展示。',
      emptyActionLabel: this.hasActiveFilter() ? '重置筛选' : '去训练',
      emptyAction: this.hasActiveFilter() ? 'reset' : 'plan',
      errorTitle: '',
      errorMessage: '',
      errorHint: '',
      errorMetaText: '',
      errorCode: '',
    });
  },

  handleFailure(response, append) {
    const body = bodyError(response);
    const code = body.code || '';
    const guide = historyView.guideHistoryError(code, response && response.statusCode, 'list');
    if (append) {
      this.setData({ moreError: true, footerText: '加载失败，点击重试' });
      wx.showToast({ title: body.message || guide.message, icon: 'none' });
      return;
    }
    this.setData({
      status: 'error',
      items: [],
      hasMore: false,
      footerText: '',
      errorTitle: guide.title,
      errorMessage: body.message || guide.message,
      errorHint: guide.hint,
      errorCode: code,
      errorMetaText: buildErrorMeta(response && response.statusCode, code, body.requestId),
    });
  },

  handleNetworkError(error, append) {
    const detail = error && error.message ? '（' + error.message + '）' : '';
    if (append) {
      this.setData({ moreError: true, footerText: '加载失败，点击重试' });
      wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' });
      return;
    }
    this.setData({
      status: 'error',
      items: [],
      hasMore: false,
      footerText: '',
      errorTitle: '网络连接失败',
      errorMessage: '无法连接训练历史服务，请检查网络后重试。',
      errorHint: '本地联调请确认 API 已启动，并在微信开发者工具中关闭合法域名校验' + detail + '。',
      errorCode: 'NETWORK_ERROR',
      errorMetaText: '错误码 NETWORK_ERROR',
    });
  },

  hasActiveFilter() {
    return Boolean(this.data.statusValue) || this.data.rangeValue !== 'all';
  },

  selectStatus(event) {
    const value = event.currentTarget.dataset.value || '';
    if (value === this.data.statusValue) {
      return;
    }
    this.setData({
      statusValue: value,
      statusFilters: historyView.formatFilterOptions(historyView.STATUS_FILTERS, value),
    });
    return this.reload();
  },

  selectRange(event) {
    const value = event.currentTarget.dataset.value || 'all';
    if (value === this.data.rangeValue) {
      return;
    }
    this.window = historyView.buildRangeWindow(value);
    this.setData({
      rangeValue: value,
      rangeFilters: historyView.formatFilterOptions(historyView.RANGE_FILTERS, value),
    });
    return this.reload();
  },

  /** 重置筛选：状态清空、时间恢复全部，并重建查询窗口 */
  resetFilters() {
    this.window = historyView.buildRangeWindow('all');
    this.setData({
      statusValue: '',
      rangeValue: 'all',
      statusFilters: historyView.formatFilterOptions(historyView.STATUS_FILTERS, ''),
      rangeFilters: historyView.formatFilterOptions(historyView.RANGE_FILTERS, 'all'),
    });
    return this.reload();
  },

  onRetry() {
    return this.reload();
  },

  onEmptyAction(event) {
    const action = event.currentTarget.dataset.action;
    if (action === 'reset') {
      this.resetFilters();
      return;
    }
    wx.navigateTo({ url: '/pages/plan/plan' });
  },

  openDetail(event) {
    const id = event.currentTarget.dataset.id;
    if (!id) {
      return;
    }
    wx.navigateTo({
      url: '/pages/history-detail/history-detail?id=' + encodeURIComponent(id),
    });
  },

  onFooterTap() {
    if (this.data.moreError) {
      this.retryLoadMore();
    }
  },
});
