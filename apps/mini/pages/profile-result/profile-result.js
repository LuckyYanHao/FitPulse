const api = require('../../utils/request');
const profileForm = require('../../utils/profile-form');
const auth = require('../../utils/auth');
const accountErasure = require('../../utils/account-erasure');

Page({
  data: {
    loading: true,
    error: '',
    errorCode: '',
    mode: 'create',
    profileId: '',
    version: 0,
    goalLabel: '—',
    goalCycleLabel: '—',
    experienceLabel: '—',
    scheduleText: '—',
    bodyText: '—',
    demographicsText: '—',
    healthSummary: [],
    healthSummaryCount: 0,
    riskFlags: [],
    riskCount: 0,
    highRiskCount: 0,
    needsMedicalClearance: false,
    advice: '',
    consentText: '—',
    updatedAt: '—',
    disclaimer: profileForm.PROFILE_DISCLAIMER,
    // 数据危险区（R-USER-002）：默认收起，展开后需勾选 + 输入确认词才能提交
    erasureOpen: false,
    erasureAck: false,
    erasurePhrase: '',
    erasurePhraseHint: accountErasure.CONFIRM_PHRASE,
    erasureScopeLabels: accountErasure.SCOPE_LABELS,
    erasureCanSubmit: false,
    erasing: false,
    erasureError: '',
  },

  onLoad(query) {
    if (!auth.guardPage()) {
      return;
    }
    const id = query && query.id ? decodeURIComponent(query.id) : '';
    this.setData({
      mode: (query && query.mode) || 'create',
      profileId: id,
    });
    this.loadProfile(id);
  },

  loadProfile(profileId) {
    const page = this;
    page.setData({ loading: true, error: '', errorCode: '' });

    const promise = profileId ? api.getProfileById(profileId) : api.getMyProfile();

    return promise
      .then(function (res) {
        if (res.statusCode === 200 && res.data) {
          page.applyProfile(res.data);
          return;
        }
        const body = (res.data && res.data.error) || {};
        page.setData({
          loading: false,
          errorCode: body.code || '',
          error:
            '画像读取失败（HTTP ' +
            res.statusCode +
            '）：' +
            (body.message || '服务暂时不可用') +
            (body.requestId ? '（requestId: ' + body.requestId + '）' : ''),
        });
      })
      .catch(function (error) {
        page.setData({
          loading: false,
          error: '网络连接失败：' + error.message + '（请确认 API 已启动，且已关闭合法域名校验）',
        });
      });
  },

  applyProfile(profile) {
    const body = profile.body || {};
    const demographics = profile.demographics || {};
    const schedule = profile.schedule || {};
    const consent = profile.consent || {};
    const healthSummary = profileForm.summarizeHealth(profile.health);
    let healthCount = 0;
    healthSummary.forEach(function (item) {
      healthCount += item.count;
    });

    const riskFlags = (profile.riskFlags || []).map(function (flag) {
      const severity = profileForm.SEVERITY_META[flag.severity] || profileForm.SEVERITY_META.info;
      return {
        code: flag.code,
        label: profileForm.RISK_LABELS[flag.code] || '风险标记',
        severityLabel: severity.label,
        severityClass: severity.className,
        message: flag.message,
        requiresMedicalClearance: Boolean(flag.requiresMedicalClearance),
        requiresGuardianConsent: Boolean(flag.requiresGuardianConsent),
      };
    });
    let highRiskCount = 0;
    let needsMedicalClearance = false;
    riskFlags.forEach(function (flag) {
      if (flag.severityClass === 'high') {
        highRiskCount += 1;
      }
      if (flag.requiresMedicalClearance) {
        needsMedicalClearance = true;
      }
    });

    let advice = '未命中风险标记，仍建议循序渐进并关注身体反馈。';
    if (highRiskCount > 0) {
      advice = '存在高风险标记：建议先咨询医生或专业人员，再开始或加强训练。';
    } else if (riskFlags.length > 0) {
      advice = '存在需关注的标记：训练强度与方式需按提示调整，并留意身体反馈。';
    }

    const bodyParts = [];
    if (body.heightCm !== null && body.heightCm !== undefined) {
      bodyParts.push('身高 ' + body.heightCm + 'cm');
    }
    if (body.weightKg !== null && body.weightKg !== undefined) {
      bodyParts.push('体重 ' + body.weightKg + 'kg');
    }
    if (body.bodyFatPct !== null && body.bodyFatPct !== undefined) {
      bodyParts.push('体脂率 ' + body.bodyFatPct + '%');
    }
    if (body.waistCm !== null && body.waistCm !== undefined) {
      bodyParts.push('腰围 ' + body.waistCm + 'cm');
    }
    if (body.restingHeartRate !== null && body.restingHeartRate !== undefined) {
      bodyParts.push('静息心率 ' + body.restingHeartRate + ' 次/分');
    }

    const demographicParts = [];
    if (demographics.sex) {
      demographicParts.push(
        '性别 ' + profileForm.labelOf(profileForm.SEX_OPTIONS, demographics.sex),
      );
    }
    if (demographics.birthYear) {
      demographicParts.push('出生年份 ' + demographics.birthYear);
    }

    const consentParts = ['个人信息处理 ' + consent.dataProcessingVersion];
    if (consent.sensitiveProcessingVersion) {
      consentParts.push('健康数据单独同意 ' + consent.sensitiveProcessingVersion);
    }
    if (consent.guardianConsentVersion) {
      consentParts.push('监护人同意 ' + consent.guardianConsentVersion);
    }

    this.setData({
      loading: false,
      profileId: profile.id,
      version: profile.version,
      goalLabel: profileForm.labelOf(profileForm.GOAL_OPTIONS, profile.goal),
      goalCycleLabel:
        profile.goalCycleWeeks === null || profile.goalCycleWeeks === undefined
          ? '未填写'
          : profile.goalCycleWeeks + ' 周',
      experienceLabel: profileForm.labelOf(profileForm.EXPERIENCE_OPTIONS, profile.experienceLevel),
      scheduleText:
        '每周 ' +
        (schedule.sessionsPerWeek === undefined ? '—' : schedule.sessionsPerWeek) +
        ' 次 · 每次 ' +
        (schedule.sessionMinutes === undefined ? '—' : schedule.sessionMinutes) +
        ' 分钟',
      bodyText: bodyParts.length > 0 ? bodyParts.join(' · ') : '未填写',
      demographicsText: demographicParts.length > 0 ? demographicParts.join(' · ') : '未填写',
      healthSummary: healthSummary,
      healthSummaryCount: healthCount,
      riskFlags: riskFlags,
      riskCount: riskFlags.length,
      highRiskCount: highRiskCount,
      needsMedicalClearance: needsMedicalClearance,
      advice: advice,
      consentText: consentParts.join(' · '),
      updatedAt: profileForm.formatDateTime(profile.updatedAt),
      disclaimer: profile.disclaimer || profileForm.PROFILE_DISCLAIMER,
    });

    // 高危独立告知：仅依据服务端 riskFlags，不在端侧判定风险
    if (highRiskCount > 0 && !this.riskAcknowledged) {
      this.riskAcknowledged = true;
      wx.showModal({
        title: '风险提示',
        content:
          '本次画像存在高风险标记，需由医生或专业人员评估后，再进行中高强度训练。详细提示见本页「风险标记与建议」，该标记不可自行解除。',
        showCancel: false,
        confirmText: '我已知悉',
      });
    }
  },

  retry() {
    this.loadProfile(this.data.profileId);
  },

  goEdit() {
    wx.redirectTo({ url: '/pages/profile/profile?mode=edit' });
  },

  goPlan() {
    wx.navigateTo({ url: '/pages/plan/plan?autoGenerate=1' });
  },

  goCreate() {
    wx.redirectTo({ url: '/pages/profile/profile' });
  },

  /** 数据危险区：展开注销二次确认面板（默认收起，避免误触） */
  openErasure() {
    if (this.data.erasing) {
      return;
    }
    this.setData({ erasureOpen: true, erasureError: '' });
  },

  closeErasure() {
    if (this.data.erasing) {
      return;
    }
    this.setData({
      erasureOpen: false,
      erasureAck: false,
      erasurePhrase: '',
      erasureCanSubmit: false,
      erasureError: '',
    });
  },

  /** 勾选「我已知晓不可恢复」；未勾选时即使确认词正确也不允许提交 */
  toggleErasureAck() {
    if (this.data.erasing) {
      return;
    }
    const acknowledged = !this.data.erasureAck;
    this.setData({
      erasureAck: acknowledged,
      erasureError: '',
      erasureCanSubmit: accountErasure.canSubmit(acknowledged, this.data.erasurePhrase),
    });
  },

  onErasurePhraseInput(e) {
    const phrase = (e.detail && e.detail.value) || '';
    this.setData({
      erasurePhrase: phrase,
      erasureError: '',
      erasureCanSubmit: accountErasure.canSubmit(this.data.erasureAck, phrase),
    });
  },

  /**
   * 二次确认通过后调用 `DELETE /api/v1/auth/me`：
   * 首次注销（erased=true）与幂等重放（alreadyErased=true）都按成功收尾；
   * 401/429/网络失败只在页内给可读提示，端侧不清登录态，便于用户重试。
   */
  submitErasure() {
    const page = this;
    if (page.data.erasing) {
      return;
    }
    if (!accountErasure.canSubmit(page.data.erasureAck, page.data.erasurePhrase)) {
      page.setData({
        erasureError:
          '请先勾选「我已知晓」并逐字输入「' + accountErasure.CONFIRM_PHRASE + '」后再提交。',
      });
      return;
    }

    page.setData({ erasing: true, erasureError: '', erasureCanSubmit: false });

    api
      .eraseMyAccount()
      .then(function (res) {
        if (accountErasure.isErased(res)) {
          // 账号已不存在：清本地登录态与缓存并回登录页，不再保留本页数据
          accountErasure.finishErased();
          return;
        }
        page.setData({
          erasing: false,
          erasureError: accountErasure.describeFailure(res),
          erasureCanSubmit: accountErasure.canSubmit(page.data.erasureAck, page.data.erasurePhrase),
        });
      })
      .catch(function (error) {
        page.setData({
          erasing: false,
          erasureError: accountErasure.describeNetworkFailure(error),
          erasureCanSubmit: accountErasure.canSubmit(page.data.erasureAck, page.data.erasurePhrase),
        });
      });
  },

  goHome() {
    wx.reLaunch({ url: '/pages/index/index' });
  },
});
