/**
 * Equifax PIN 提交页 reCAPTCHA 竞态修复脚本
 *
 * 适用页面: https://my.equifax.com/pin  (#/ptp-submit-pin)
 *
 * 用法: 打开页面 -> 填好邮箱和验证码 -> F12 打开 Console -> 粘贴本脚本 -> 回车
 *       出现绿色横幅后，手动点击 Continue 按钮。
 *
 * 原理: 页面 ngOnInit 中 loadRecaptchaV3Script() 依赖的开关位在异步 appConfig
 *       返回前读取，导致 Enterprise 脚本从未加载、隐藏的 reCaptcha 必填字段
 *       永远为空、表单恒为 ng-invalid，提交函数在第一道校验处静默 return。
 *       本脚本补上这次缺失的脚本加载，并经页面自带的官方钩子 setCaptchaValue
 *       注入 Google 真实签发的 token。
 */
(async () => {
  const KEY = '6LdEqtIsAAAAAJad3pbTmUuo3BHj-To3jPkLOm8E';

  if (!location.href.includes('ptp-submit-pin')) {
    alert('请先打开 https://my.equifax.com/pin 页面，再运行本脚本');
    return;
  }
  if (typeof window.setCaptchaValue !== 'function') {
    alert('页面还没加载完，等 Continue 按钮出现后再运行');
    return;
  }

  // 1. 加载页面本该加载、却因竞态漏掉的 Enterprise 脚本
  if (!(window.grecaptcha && window.grecaptcha.enterprise)) {
    const s = document.createElement('script');
    s.id = 'recaptcha-v3-script';
    s.src = 'https://www.google.com/recaptcha/enterprise.js?render=' + KEY;
    s.async = true;
    s.defer = true;
    document.head.appendChild(s);
  }

  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    if (window.grecaptcha && window.grecaptcha.enterprise && window.grecaptcha.enterprise.execute) break;
    await new Promise(r => setTimeout(r, 200));
  }
  if (!(window.grecaptcha && window.grecaptcha.enterprise && window.grecaptcha.enterprise.execute)) {
    alert('reCAPTCHA Enterprise 加载失败，请检查网络能否访问 google.com 后重试');
    return;
  }

  // 2. 向 Google 申请真实 token
  let token;
  try {
    token = await window.grecaptcha.enterprise.execute(KEY, { action: 'register' });
  } catch (e) {
    alert('获取 reCAPTCHA token 失败: ' + (e && e.message || e));
    return;
  }

  // 3. 通过页面自带的官方钩子灌入表单
  window.setCaptchaValue(token);
  await new Promise(r => setTimeout(r, 300));

  const form = document.getElementById('idForm');
  const ok = form && form.className.includes('ng-valid');

  // 4. 提示结果（不自动提交，由使用者手动点 Continue）
  const bar = document.createElement('div');
  bar.style.cssText =
    'position:fixed;top:0;left:0;right:0;z-index:99999;padding:14px;' +
    'font:16px/1.5 system-ui;text-align:center;color:#fff;' +
    'background:' + (ok ? '#1a7f37' : '#b3261e');
  bar.textContent = ok
    ? '✅ reCAPTCHA 已就绪，表单校验通过（token ' + token.length + ' 字符）。请填好邮箱和验证码后点 Continue。'
    : '⚠ token 已注入，但表单仍未通过校验，请检查邮箱和验证码是否填写完整。';
  document.body.appendChild(bar);
  setTimeout(() => bar.remove(), 12000);

  console.log('[equifax-fix] formClass =', form && form.className);
  console.log('[equifax-fix] tokenLength =', token.length);
})();
