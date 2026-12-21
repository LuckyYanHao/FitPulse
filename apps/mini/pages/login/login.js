const auth = require('../../utils/auth');

/** 服务端字段路径 → 页面字段，避免端侧重复实现校验规则 */
function mapFieldErrors(details) {
  const errors = {};
  (details || []).forEach(function (detail) {
    const field = (detail && detail.field) || '';
    let name = '';
    if (field.indexOf('body.email') === 0) {
      name = 'email';
    } else if (field.indexOf('body.password') === 0) {
      name = 'password';
    }
    if (name && !errors[name]) {
      errors[name] = detail.message || '';
    }
  });
  return errors;
}

Page({
  data: {
    mode: 'login',
    email: '',
    password: '',
    confirmPassword: '',
    errors: {},
    formError: '',
    submitting: false,
    redirect: '',
  },

  onLoad(query) {
    const raw = query && query.redirect ? decodeURIComponent(query.redirect) : '';
    this.setData({ redirect: auth.isValidRedirect(raw) ? raw : '' });
  },

  switchMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode === this.data.mode) {
      return;
    }
    this.setData({
      mode: mode,
      password: '',
      confirmPassword: '',
      errors: {},
      formError: '',
    });
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    const patch = {};
    patch[field] = e.detail.value;
    patch['errors.' + field] = '';
    patch.formError = '';
    this.setData(patch);
  },

  validate() {
    const page = this;
    const errors = {};
    if (!page.data.email.trim()) {
      errors.email = '请输入邮箱';
    }
    if (!page.data.password) {
      errors.password = '请输入密码';
    }
    if (page.data.mode === 'register') {
      if (!page.data.confirmPassword) {
        errors.confirmPassword = '请再次输入密码';
      } else if (page.data.confirmPassword !== page.data.password) {
        errors.confirmPassword = '两次输入的密码不一致';
      }
    }
    return errors;
  },

  submit() {
    const page = this;
    if (page.data.submitting) {
      return;
    }
    const errors = page.validate();
    if (Object.keys(errors).length > 0) {
      page.setData({ errors: errors, formError: '' });
      return;
    }

    const email = page.data.email.trim();
    const password = page.data.password;
    const isRegister = page.data.mode === 'register';
    page.setData({ submitting: true, errors: {}, formError: '' });

    const promise = isRegister ? auth.register(email, password) : auth.login(email, password);
    promise
      .then(function (res) {
        page.handleResponse(res);
      })
      .catch(function (error) {
        page.setData({
          submitting: false,
          formError: '网络异常：' + error.message + '（请确认 API 已启动，且已关闭合法域名校验）',
        });
      });
  },

  handleResponse(res) {
    const page = this;
    const isRegister = page.data.mode === 'register';
    const expectedStatus = isRegister ? 201 : 200;

    if (res.statusCode === expectedStatus && res.data && res.data.tokens) {
      page.setData({ submitting: false });
      wx.showToast({ title: isRegister ? '注册成功' : '登录成功', icon: 'success' });
      // 登录后回原页面（redirect 已在 onLoad 校验为小程序内部路径）
      wx.reLaunch({ url: page.data.redirect || auth.HOME_PAGE });
      return;
    }

    const error = (res.data && res.data.error) || {};
    const code = error.code || '';
    const details = error.details || [];

    if (res.statusCode === 400) {
      const fieldErrors = mapFieldErrors(details);
      if (Object.keys(fieldErrors).length > 0) {
        page.setData({ submitting: false, errors: fieldErrors });
        return;
      }
      page.setData({ submitting: false, formError: error.message || '请检查填写内容' });
      return;
    }

    if (res.statusCode === 401) {
      page.setData({ submitting: false, formError: error.message || '邮箱或密码不正确' });
      return;
    }

    if (res.statusCode === 409 && code === 'EMAIL_ALREADY_REGISTERED') {
      page.setData({
        submitting: false,
        errors: { email: error.message || '该邮箱已注册，请直接登录' },
      });
      return;
    }

    if (res.statusCode === 429) {
      const detail = details[0] || {};
      const waitText = detail.retryAfterSec ? '（约 ' + detail.retryAfterSec + ' 秒后可重试）' : '';
      page.setData({
        submitting: false,
        formError: (error.message || '尝试过于频繁，请稍后再试') + waitText,
      });
      return;
    }

    page.setData({
      submitting: false,
      formError:
        '操作失败（HTTP ' +
        res.statusCode +
        '）：' +
        (error.message || '服务暂时不可用') +
        (error.requestId ? '（requestId: ' + error.requestId + '）' : ''),
    });
  },
});
