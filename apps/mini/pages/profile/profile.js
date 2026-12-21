const api = require('../../utils/request');
const profileForm = require('../../utils/profile-form');
const auth = require('../../utils/auth');

const CURRENT_YEAR = new Date().getFullYear();

function buildChips(options, selected) {
  return options.map(function (option) {
    return {
      value: option.value,
      label: option.label,
      active: selected.indexOf(option.value) >= 0,
    };
  });
}

function createForm() {
  return {
    sex: '',
    birthYear: '',
    heightCm: '',
    weightKg: '',
    agreeService: false,
    agreeSensitive: false,
    agreeGuardian: false,
    healthDeclared: '',
    conditions: [],
    cardiovascularSymptoms: [],
    surgery: false,
    surgeryYear: '',
    surgeryRecencyWeeks: '',
    doctorRestrictionRestricted: false,
    doctorRestrictionNote: '',
    injuryAreas: [],
    injuryStatus: '',
    medications: '',
    pregnancyStatus: '',
    goal: '',
    goalCycleWeeks: '',
    experienceLevel: '',
    sessionsPerWeek: '',
    sessionMinutes: '',
    bodyFatPct: '',
    waistCm: '',
    restingHeartRate: '',
    systolicBp: '',
    diastolicBp: '',
    fastingGlucoseMmol: '',
    eatingDisorder: false,
  };
}

Page({
  data: {
    step: 1,
    stepLabels: ['基础信息', '健康史', '训练目标'],
    form: createForm(),
    errors: {},
    yearRange: profileForm.buildYearRange(CURRENT_YEAR),
    sexOptions: profileForm.SEX_OPTIONS,
    goalOptions: profileForm.GOAL_OPTIONS,
    experienceOptions: profileForm.EXPERIENCE_OPTIONS,
    conditionChips: buildChips(profileForm.CONDITION_OPTIONS, []),
    symptomChips: buildChips(profileForm.CARDIOVASCULAR_SYMPTOM_OPTIONS, []),
    goalCycleOptions: profileForm.GOAL_CYCLE_OPTIONS,
    injuryAreaChips: buildChips(profileForm.INJURY_AREA_OPTIONS, []),
    injuryStatusOptions: profileForm.INJURY_STATUS_OPTIONS,
    pregnancyOptions: profileForm.PREGNANCY_OPTIONS,
    weekOptions: profileForm.buildWeekOptions(),
    minuteOptions: profileForm.SESSION_MINUTE_OPTIONS,
    isMinor: false,
    mode: 'create',
    profileId: '',
    version: 0,
    healthLocked: false,
    healthTouched: false,
    healthSummary: [],
    healthSummaryCount: 0,
    showEnhanced: false,
    loading: true,
    submitting: false,
    blocked: false,
    loadError: '',
    loadErrorCode: '',
    submitError: '',
    notice: '',
    disclaimer: profileForm.DISCLAIMER_TEXT,
  },

  onLoad(query) {
    if (!auth.guardPage()) {
      return;
    }
    if (query && query.mode === 'edit') {
      this.setData({ mode: 'edit' });
    }
    this.refreshChips();
    this.loadProfile();
  },

  /** 多选 chip 的选中态在 JS 侧计算（WXML 不支持 indexOf 等方法调用） */
  refreshChips() {
    const form = this.data.form;
    this.setData({
      conditionChips: buildChips(profileForm.CONDITION_OPTIONS, form.conditions),
      symptomChips: buildChips(
        profileForm.CARDIOVASCULAR_SYMPTOM_OPTIONS,
        form.cardiovascularSymptoms,
      ),
      injuryAreaChips: buildChips(profileForm.INJURY_AREA_OPTIONS, form.injuryAreas),
    });
  },

  /** 同意项勾选（默认不勾选，必须主动点击） */
  toggleConsent(e) {
    const field = e.currentTarget.dataset.field;
    const patch = {};
    patch['form.' + field] = !this.data.form[field];
    patch['errors.' + field] = '';
    this.setData(patch);
  },

  /** 读取当前用户画像：200 回显并进入编辑模式；404 进入新建模式；401/其它展示可重试错误 */
  loadProfile() {
    const page = this;
    page.setData({
      loading: true,
      loadError: '',
      loadErrorCode: '',
      submitError: '',
      blocked: false,
    });

    return api
      .getMyProfile()
      .then(function (res) {
        if (res.statusCode === 200 && res.data) {
          page.applyProfile(res.data);
          return;
        }
        if (res.statusCode === 404) {
          page.setData({
            loading: false,
            mode: 'create',
            notice: '尚未建档，请填写以下信息完成建档。',
          });
          return;
        }
        page.handleLoadFailure(res);
      })
      .catch(function (error) {
        page.setData({
          loading: false,
          loadError:
            '网络连接失败：' + error.message + '（请确认 API 已启动，且已关闭合法域名校验）',
        });
      });
  },

  applyProfile(profile) {
    const demographics = profile.demographics || {};
    const body = profile.body || {};
    const schedule = profile.schedule || {};
    const consent = profile.consent || {};
    const healthSummary = profileForm.summarizeHealth(profile.health);
    let healthCount = 0;
    healthSummary.forEach(function (item) {
      healthCount += item.count;
    });

    this.setData({
      loading: false,
      mode: 'edit',
      profileId: profile.id,
      version: profile.version,
      isMinor: demographics.birthYear ? CURRENT_YEAR - demographics.birthYear < 18 : false,
      form: {
        sex: demographics.sex || '',
        birthYear: demographics.birthYear ? String(demographics.birthYear) : '',
        heightCm:
          body.heightCm === null || body.heightCm === undefined ? '' : String(body.heightCm),
        weightKg:
          body.weightKg === null || body.weightKg === undefined ? '' : String(body.weightKg),
        agreeService: true,
        agreeSensitive: Boolean(consent.sensitiveProcessingVersion),
        agreeGuardian: Boolean(consent.guardianConsentVersion),
        healthDeclared: '',
        conditions: [],
        cardiovascularSymptoms: [],
        surgery: false,
        surgeryYear: '',
        surgeryRecencyWeeks: '',
        doctorRestrictionRestricted: false,
        doctorRestrictionNote: '',
        injuryAreas: [],
        injuryStatus: '',
        medications: '',
        pregnancyStatus: '',
        goal: profile.goal || '',
        goalCycleWeeks:
          profile.goalCycleWeeks === null || profile.goalCycleWeeks === undefined
            ? ''
            : profile.goalCycleWeeks,
        experienceLevel: profile.experienceLevel || '',
        sessionsPerWeek:
          schedule.sessionsPerWeek === null || schedule.sessionsPerWeek === undefined
            ? ''
            : schedule.sessionsPerWeek,
        sessionMinutes:
          schedule.sessionMinutes === null || schedule.sessionMinutes === undefined
            ? ''
            : schedule.sessionMinutes,
        bodyFatPct:
          body.bodyFatPct === null || body.bodyFatPct === undefined ? '' : String(body.bodyFatPct),
        waistCm: body.waistCm === null || body.waistCm === undefined ? '' : String(body.waistCm),
        restingHeartRate:
          body.restingHeartRate === null || body.restingHeartRate === undefined
            ? ''
            : String(body.restingHeartRate),
        systolicBp: '',
        diastolicBp: '',
        fastingGlucoseMmol: '',
        eatingDisorder: false,
      },
      healthLocked: true,
      healthTouched: false,
      healthSummary: healthSummary,
      healthSummaryCount: healthCount,
      notice: '已加载你的画像（当前版本 v' + profile.version + '）。健康史等敏感信息默认掩码显示。',
      errors: {},
    });
    this.refreshChips();
  },

  handleLoadFailure(res) {
    const error = (res.data && res.data.error) || {};
    if (res.statusCode === 401) {
      this.setData({
        loading: false,
        blocked: true,
        loadErrorCode: error.code || 'UNAUTHENTICATED',
        loadError:
          '登录状态已失效（401）：' +
          (error.message || '缺少有效的登录态') +
          '。请重新登录后重试。',
      });
      return;
    }
    this.setData({
      loading: false,
      loadErrorCode: error.code || '',
      loadError:
        '画像读取失败（HTTP ' +
        res.statusCode +
        '）：' +
        (error.message || '服务暂时不可用') +
        (error.requestId ? '（requestId: ' + error.requestId + '）' : ''),
    });
  },

  retryLoad() {
    this.refreshChips();
    this.loadProfile();
  },

  /** 多选 chip 的选中态在 JS 侧计算（WXML 不支持 indexOf 等方法调用） */
  refreshChips() {
    const form = this.data.form;
    this.setData({
      conditionChips: buildChips(profileForm.CONDITION_OPTIONS, form.conditions),
      symptomChips: buildChips(
        profileForm.CARDIOVASCULAR_SYMPTOM_OPTIONS,
        form.cardiovascularSymptoms,
      ),
      injuryAreaChips: buildChips(profileForm.INJURY_AREA_OPTIONS, form.injuryAreas),
    });
  },

  /** 同意项勾选（默认不勾选，必须主动点击） */
  toggleConsent(e) {
    const field = e.currentTarget.dataset.field;
    const patch = {};
    patch['form.' + field] = !this.data.form[field];
    patch['errors.' + field] = '';
    this.setData(patch);
  },

  /** 单选取值（性别、目标、运动基础、频次、时长、孕产、伤病状态） */
  onSelect(e) {
    const field = e.currentTarget.dataset.field;
    let value = e.currentTarget.dataset.value;
    if (value === undefined) {
      value = '';
    }
    if (field === 'sessionsPerWeek' || field === 'sessionMinutes' || field === 'goalCycleWeeks') {
      value = Number(value);
    }
    const patch = {};
    patch['form.' + field] = value;
    patch['errors.' + field] = '';
    this.setData(patch);

    if (field === 'birthYear') {
      const age = CURRENT_YEAR - Number(value);
      this.setData({ isMinor: age < 18 });
    }
  },

  /** 多选取值（慢病、伤病部位） */
  onToggleArray(e) {
    const field = e.currentTarget.dataset.field;
    const value = e.currentTarget.dataset.value;
    const current = (this.data.form[field] || []).slice();
    const index = current.indexOf(value);
    if (index >= 0) {
      current.splice(index, 1);
    } else {
      current.push(value);
    }
    const patch = {};
    patch['form.' + field] = current;
    patch['errors.' + field] = '';
    const page = this;
    this.setData(patch, function () {
      page.refreshChips();
    });
  },

  /** 布尔开关（手术史、医生限制、进食行为自述） */
  onSwitch(e) {
    const field = e.currentTarget.dataset.field;
    const checked = e.detail.value;
    const patch = {};
    patch['form.' + field] = checked;
    patch['errors.' + field] = '';
    if (field === 'surgery' && !checked) {
      patch['form.surgeryRecencyWeeks'] = '';
      patch['errors.surgeryRecencyWeeks'] = '';
    }
    if (field === 'doctorRestrictionRestricted' && !checked) {
      patch['form.doctorRestrictionNote'] = '';
      patch['errors.doctorRestrictionNote'] = '';
    }
    this.setData(patch);
  },

  /** 健康史声明：以上皆无 / 有健康史；选「以上皆无」时清空已填健康明细，避免误提交 */
  onHealthDeclared(e) {
    const value = e.currentTarget.dataset.value;
    const patch = {
      'form.healthDeclared': value,
      'errors.healthDeclared': '',
    };
    if (value === 'none') {
      patch['form.conditions'] = [];
      patch['form.cardiovascularSymptoms'] = [];
      patch['form.doctorRestrictionRestricted'] = false;
      patch['form.doctorRestrictionNote'] = '';
      patch['form.surgery'] = false;
      patch['form.surgeryYear'] = '';
      patch['form.surgeryRecencyWeeks'] = '';
      patch['form.injuryAreas'] = [];
      patch['form.injuryStatus'] = '';
      patch['form.medications'] = '';
    }
    const page = this;
    this.setData(patch, function () {
      page.refreshChips();
    });
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    const patch = {};
    patch['form.' + field] = e.detail.value;
    patch['errors.' + field] = '';
    this.setData(patch);
  },

  onBirthYearChange(e) {
    const value = e.detail.value;
    const age = CURRENT_YEAR - Number(value);
    this.setData({
      'form.birthYear': value,
      'errors.birthYear': '',
      isMinor: age < 18,
    });
  },

  onSurgeryYearChange(e) {
    this.setData({
      'form.surgeryYear': e.detail.value,
      'errors.surgeryYear': '',
    });
  },

  toggleEnhanced() {
    this.setData({ showEnhanced: !this.data.showEnhanced });
  },

  /** 编辑模式下主动重新填写健康史（保存后整体替换已有记录） */
  unlockHealth() {
    this.setData({
      healthLocked: false,
      healthTouched: true,
      'form.healthDeclared': '',
      'form.conditions': [],
      'form.cardiovascularSymptoms': [],
      'form.surgery': false,
      'form.surgeryYear': '',
      'form.surgeryRecencyWeeks': '',
      'form.doctorRestrictionRestricted': false,
      'form.doctorRestrictionNote': '',
      'form.injuryAreas': [],
      'form.injuryStatus': '',
      'form.medications': '',
      'form.pregnancyStatus': '',
      notice: '重新填写健康史：保存后将整体替换原有健康记录（历史版本由服务端留痕）。',
      errors: {},
    });
    this.refreshChips();
  },

  scrollTop() {
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },

  goPrev() {
    if (this.data.step <= 1) {
      return;
    }
    this.setData({ step: this.data.step - 1, errors: {} });
    this.scrollTop();
  },

  goNext() {
    const page = this;
    const step = page.data.step;
    if (step === 1) {
      const result = profileForm.validateStep1(page.data.form, CURRENT_YEAR);
      if (Object.keys(result.errors).length > 0) {
        page.setData({ errors: result.errors, isMinor: result.isMinor });
        page.scrollTop();
        return;
      }
      page.setData({ step: 2, errors: {}, isMinor: result.isMinor });
      page.scrollTop();
      return;
    }
    if (step === 2) {
      if (!page.data.healthLocked) {
        const errors = profileForm.validateStep2(page.data.form);
        if (Object.keys(errors).length > 0) {
          page.setData({ errors: errors });
          page.scrollTop();
          return;
        }
      }
      page.setData({ step: 3, errors: {} });
      page.scrollTop();
    }
  },

  /** 提交前对全部步骤执行 L1 校验，并定位到首个出错步骤 */
  validateAll() {
    const page = this;
    const step1 = profileForm.validateStep1(page.data.form, CURRENT_YEAR);
    if (Object.keys(step1.errors).length > 0) {
      page.setData({ errors: step1.errors, step: 1, isMinor: step1.isMinor });
      return false;
    }
    if (!page.data.healthLocked) {
      const step2Errors = profileForm.validateStep2(page.data.form);
      if (Object.keys(step2Errors).length > 0) {
        page.setData({ errors: step2Errors, step: 2 });
        return false;
      }
    }
    const step3Errors = profileForm.validateStep3(page.data.form);
    if (Object.keys(step3Errors).length > 0) {
      page.setData({ errors: step3Errors, step: 3 });
      return false;
    }
    return true;
  },

  /** 跳过增强画像：增强字段全部选填，直接按必填项提交 */
  skipEnhanced() {
    this.setData({
      showEnhanced: false,
      'form.bodyFatPct': '',
      'form.waistCm': '',
      'form.restingHeartRate': '',
      'form.systolicBp': '',
      'form.diastolicBp': '',
      'form.fastingGlucoseMmol': '',
      'form.eatingDisorder': false,
    });
    this.submit();
  },

  onSubmit() {
    this.submit();
  },

  submit() {
    const page = this;
    if (page.data.submitting || page.data.loading || page.data.blocked) {
      return;
    }
    if (!page.validateAll()) {
      page.scrollTop();
      return;
    }

    page.setData({ submitting: true, errors: {}, submitError: '' });

    const isEdit = page.data.mode === 'edit' && Boolean(page.data.profileId);
    const promise = isEdit
      ? api.updateProfile(
          page.data.profileId,
          profileForm.buildUpdatePayload(
            page.data.form,
            page.data.version,
            page.data.healthTouched,
          ),
        )
      : api.createProfile(profileForm.buildCreatePayload(page.data.form));

    promise
      .then(function (res) {
        page.handleSubmitResponse(res);
      })
      .catch(function (error) {
        page.setData({
          submitting: false,
          submitError: '网络异常，保存未完成：' + error.message + '。已填写内容保留在本页。',
        });
        wx.showToast({ title: '保存失败，请重试', icon: 'none' });
      });
  },

  handleSubmitResponse(res) {
    const page = this;
    if (res.statusCode === 200 || res.statusCode === 201) {
      const profile = res.data || {};
      page.setData({ submitting: false, profileId: profile.id, version: profile.version });
      wx.showToast({
        title: page.data.mode === 'edit' ? '画像已更新' : '建档完成',
        icon: 'success',
      });
      wx.redirectTo({
        url:
          '/pages/profile-result/profile-result?id=' +
          encodeURIComponent(profile.id || '') +
          '&mode=' +
          page.data.mode,
      });
      return;
    }

    const error = (res.data && res.data.error) || {};
    const errorCode = error.code || '';

    if (res.statusCode === 401) {
      page.setData({
        submitting: false,
        submitError:
          '登录状态已失效（401）：' +
          (error.message || '缺少有效的登录态') +
          '。请重新登录；已填写内容保留在本页。',
      });
      wx.showToast({ title: '登录已失效', icon: 'none' });
      return;
    }

    if (res.statusCode === 400) {
      const mapped = profileForm.mapServerDetails(error.details);
      const nextErrors = Object.assign({}, page.data.errors, mapped.errors);
      page.setData({ submitting: false, errors: nextErrors });
      if (mapped.step) {
        page.setData({ step: mapped.step });
      }
      page.scrollTop();
      wx.showToast({ title: error.message || '请检查填写内容', icon: 'none' });
      return;
    }

    if (res.statusCode === 409 && errorCode === 'PROFILE_ALREADY_EXISTS') {
      page.handleAlreadyExists();
      return;
    }

    if (res.statusCode === 409 && errorCode === 'VERSION_CONFLICT') {
      page.handleVersionConflict(error);
      return;
    }

    page.setData({
      submitting: false,
      submitError:
        '保存失败（HTTP ' +
        res.statusCode +
        '）：' +
        (error.message || '服务暂时不可用') +
        (error.requestId ? '（requestId: ' + error.requestId + '）' : ''),
    });
    wx.showToast({ title: '保存失败，请重试', icon: 'none' });
  },

  /** 409 重复建档：不覆盖服务端数据，切换到编辑模式并保留当前填写内容 */
  handleAlreadyExists() {
    const page = this;
    api
      .getMyProfile()
      .then(function (res) {
        if (res.statusCode !== 200 || !res.data) {
          page.setData({
            submitting: false,
            submitError: '已存在画像，请返回首页点击「查看我的画像」后编辑。',
          });
          wx.showToast({ title: '已存在画像', icon: 'none' });
          return;
        }
        page.setData({
          submitting: false,
          mode: 'edit',
          profileId: res.data.id,
          version: res.data.version,
          healthTouched: page.data.form.healthDeclared === 'has',
          notice:
            '该用户已存在画像，已切换为更新模式（当前版本 v' +
            res.data.version +
            '）。请确认填写内容后再次点击「保存画像」。',
        });
        wx.showModal({
          title: '已存在画像',
          content: '已切换为更新模式，再次点击「保存画像」将更新现有画像。',
          showCancel: false,
        });
      })
      .catch(function () {
        page.setData({ submitting: false, submitError: '已存在画像，请返回首页后重新进入编辑。' });
        wx.showToast({ title: '已存在画像', icon: 'none' });
      });
  },

  /** 409 乐观锁冲突：可选择加载最新版本，或以最新版本号重试本次修改 */
  handleVersionConflict(error) {
    const page = this;
    const detail = (error.details && error.details[0]) || {};
    const currentVersion = detail.currentVersion || page.data.version;

    wx.showModal({
      title: '画像已在其他端更新',
      content:
        '检测到更新后的版本 v' +
        currentVersion +
        '。加载最新版本会覆盖本页未保存的修改，是否加载？',
      confirmText: '加载最新',
      cancelText: '保留本页',
      success(modalRes) {
        if (modalRes.confirm) {
          page.setData({ submitting: false });
          page.loadProfile();
          return;
        }
        page.setData({
          submitting: false,
          version: currentVersion,
          notice: '已同步最新版本号 v' + currentVersion + '，可再次点击「保存画像」提交本页修改。',
        });
      },
    });
  },

  goHome() {
    wx.reLaunch({ url: '/pages/index/index' });
  },
});
