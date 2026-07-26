# Equifax PIN 提交页 reCAPTCHA 竞态修复

修复 `my.equifax.com` 邮寄验证码（PIN to Mail）提交页面上 **Continue 按钮点击无反应** 的问题。

问题出在 Equifax 前端自身的竞态条件，与用户填写的信息无关：页面所需的 reCAPTCHA Enterprise 脚本从未被加载，导致表单永远无法通过校验，提交请求在浏览器端就被静默拦截，既不发请求也不报错。

## 问题现象

在 `https://my.equifax.com/pin` 填入正确的邮箱和 10 位验证码后点击 **Continue**：

- 按钮无任何反应
- 不跳转、不报错、不弹提示
- 打开 DevTools 网络面板，**没有任何提交请求发出**（只有 Datadog、Optimizely 等第三方埋点）

## 根因分析

反编译页面打包产物 `main.<hash>.js` 后，定位到 `app-ptp-submit-pin` 组件。

### 表单定义

表单有三个字段，其中 `reCaptcha` 是页面上不可见的隐藏必填项：

```js
this.ptpSubmitPinForm = this.formBuilder.group({
  emailAddress: ["", [required, pattern(...)]],
  pin:          ["", [required, minLength(10), maxLength(10), pattern("^[A-Z0-9]{10}$")]],
  reCaptcha:    ["", this.recaptchaEnterpriseV3Enabled ? [] : [required]]
})
```

### 提交逻辑

两条分支都是静默 `return`，不产生任何用户可见的反馈：

```js
submitForm = async () => {
  if (this.recaptchaEnterpriseV3Enabled) {
    if ("VALID" !== this.ptpSubmitPinForm.status)
      return void markAllAsTouched();                    // ← 静默 return
    if (!(this.siteKey$ && typeof window.grecaptcha < "u" && window.grecaptcha.enterprise))
      return void (this.showCaptchaError = true);        // ← 静默 return
  } else if ("VALID" !== this.ptpSubmitPinForm.status) {
    return;                                              // ← 静默 return
  }
  // ...
  this.ptpService.submitPtpPin(B, F, z).subscribe(...)   // 真正的提交，永远走不到
}
```

### 竞态所在

`ngOnInit` 中，依赖 `recaptchaEnterpriseV3Enabled` 的两处判断都是同步执行的，而该字段要等 `loadAppConfigurationDetails()` 的 HTTP 响应回来才被赋值：

```js
ngOnInit() {
  this.loadAppConfigurationDetails(),   // ① 异步，回来后才设置 recaptchaEnterpriseV3Enabled = true
  this.getNewDesign(),
  this.getProductOfferDetails(),
  this.createCaptchaTestingHook(),
  this.recaptchaEnterpriseV3Enabled && (              // ② 同步执行，此刻仍是 undefined
      this.ptpSubmitPinForm.get("reCaptcha")?.clearValidators(),
      this.ptpSubmitPinForm.get("reCaptcha")?.updateValueAndValidity()),
  this.captchaService.retrieveCaptchaSiteKey("ptp-submit-pin").subscribe(e => {
      this.siteKey$ = e.siteKey,
      this.recaptchaEnterpriseV3Enabled && this.loadRecaptchaV3Script()   // ③ 同样赶在①之前
  }, e => {})
}
```

② 和 ③ 都在 ① 完成之前执行，此时 `recaptchaEnterpriseV3Enabled` 为 `undefined`（falsy），于是：

- ② 的 `clearValidators()` 没有执行 → `reCaptcha` 字段的 `required` 校验保留
- ③ 的 `loadRecaptchaV3Script()` 没有执行 → Enterprise 脚本从未加载

形成死锁：

| 检查项 | 实际状态 |
|---|---|
| `window.grecaptcha` | 存在（页面加载的是 v2 的 `api.js`） |
| `window.grecaptcha.enterprise` | **`undefined`** |
| `recaptcha-v3-script` 元素 | **不存在** |
| DOM 中的 reCAPTCHA 组件 | **未渲染**（表单只有邮箱、验证码、按钮三个子元素） |
| `reCaptcha` 表单字段 | **永远为空**，但带 `required` |

等 ① 的响应回来把开关置为 `true` 时已经太晚，提交时走 enterprise 分支，却因表单 `ng-invalid` 在第一道检查处 `return`。

### 验证证据

填入合法的邮箱和验证码后，两个输入框自身均为 `ng-valid`，但表单整体为 `ng-invalid`。仅向 `reCaptcha` 字段注入任意值，表单立即变为 `ng-valid` —— 确认它就是唯一的阻塞点。

服务端接口本身是正常的：

- `GET /consumer-registration/rest/1.0/captchaSiteKey?pageName=ptp-submit-pin` → `200`，返回有效 siteKey
- `GET /consumer-registration/rest/1.0/appConfig` → `200`，`toggles.recaptchaEnterpriseV3Enabled: true`

注意该站点密钥是 **Enterprise / v3 类型**。若误用 v2 的 `grecaptcha.render()` 渲染复选框，会得到 `密钥类型无效 / Invalid key type` 错误。v3 为无感知验证，本就不存在需要勾选的复选框。

## 修复方案

补上页面因竞态而漏掉的那一次脚本加载，然后经页面自带的官方钩子把 Google 真实签发的 token 注入表单：

1. 手动注入 `https://www.google.com/recaptcha/enterprise.js?render=<siteKey>`
2. 轮询等待 `grecaptcha.enterprise.execute` 就绪
3. 调用 `grecaptcha.enterprise.execute(KEY, { action: 'register' })` 取得 token
4. 通过页面自身注册的 `window.setCaptchaValue(token)` 写入表单并触发变更检测

`setCaptchaValue` 是页面源码 `createCaptchaTestingHook()` 主动挂到 `window` 上的官方钩子，非外部注入。token 由 Google 正常签发，不涉及任何伪造或绕过风控。

## 使用方法

1. 在浏览器中打开 `https://my.equifax.com/pin`
2. 填好邮箱和 10 位验证码
3. 按 `F12` 打开 DevTools，切到 **Console** 标签
4. 首次使用时 Chrome 会要求手动输入 `allow pasting` 并回车（仅需一次）
5. 复制 [`equifax-fix.js`](./equifax-fix.js) 全部内容，粘贴进 Console，回车
6. 页面顶部出现绿色横幅「✅ reCAPTCHA 已就绪」后，手动点击 **Continue**

### 注意事项

- **关闭 HTTP 拦截类浏览器扩展**（如 Requestly），它们可能干扰 reCAPTCHA 脚本加载，是该问题的诱因之一
- token 有效期约 2 分钟，横幅出现后请尽快点击 Continue；超时则重新执行一次脚本
- 需要能正常访问 `google.com`，Enterprise 脚本直接从 Google 加载
- 脚本**不会自动提交**。页面存在 `remainingAttempts` 机制，验证码填错次数用尽会被强制跳转至客服页面，因此提交动作保留给使用者手动确认后执行
- 验证码正则为 `^[A-Z0-9]{10}$`，大写字母与数字均放行。填错前端不会拦截，会直接消耗一次尝试机会，请注意区分易混字符（`O` 与 `0`、`Q` 与 `O` 等）

## 环境说明

- 分析对象：`my.equifax.com/consumer-registration/UCSC/`（Angular 生产构建）
- 验证浏览器：Chrome 150
- 验证时间：2026 年 7 月

站点前端更新后本脚本可能失效。若 `siteKey` 变更，请从 `GET /consumer-registration/rest/1.0/captchaSiteKey?pageName=ptp-submit-pin` 的响应中取得新值，替换脚本内的 `KEY` 常量。

## 声明

本项目为针对特定前端缺陷的故障排查记录与临时性客户端修复，仅供本人账户在正常注册流程中使用。

脚本不绕过任何安全校验：reCAPTCHA token 由 Google 正常签发，服务端的验证码校验、尝试次数限制等风控机制均完整保留。它所做的只是补齐页面自身因竞态而未能完成的初始化步骤。

## 许可

MIT
