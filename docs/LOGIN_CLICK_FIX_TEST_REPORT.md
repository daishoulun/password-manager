# 登录点击保存提示修复（JS/AJAX 登录页不弹）— QA 独立回归测试报告

- QA：严过关（Yan）· QA 工程师
- 日期：2026-12-14
- 项目：`password-vault`（本地密码管理器浏览器插件 v1.1）
- 被测 Bug：部分网站点登录能弹保存提示，部分网站（WattsMonitor / dev.hivewallbox.cn 这类 JS 处理登录页）完全不弹
- 验证方式：fresh eyes 独立复核 + 补写贴近真实页面结构的自动化测试（沙箱无浏览器 GUI，真实点击另列手工步骤）

---

## 1. 结论摘要

| 项目 | 结论 |
| --- | --- |
| 最终通过率 | **247/247**（23 个测试文件），退出码 0 |
| 新增 QA 独立用例 | 32 例（`tests/qa-login-click-wattsmonitor.test.ts`），全绿 |
| 路由判定 | **NoOne**（源码无残余 Bug；1 处测试代码 bug 已由 QA 自修） |
| 根因是否真被证明修复 | **是**。以 WattsMonitor 真实 DOM 结构（用户名仅 placeholder 标识、验证码框紧邻、`<button type="button">Login</button>`、无 form、不派发 submit）驱动点击，稳定弹出保存浮层且用户名正确；该场景在旧代码（仅 submit 监听）下 `handleSubmit` 永不执行，不可能弹窗 |
| 已知限制 | 沙箱无真实浏览器 GUI；unpacked 加载与线上真实网页点击需用户手工验证（见第 8 节） |

---

## 2. 命令与真实退出码

所有命令在项目根目录执行，均为本轮实际运行结果。

| 命令 | 退出码 | 结果摘要 |
| --- | --- | --- |
| `npm test` | 0 | Test Files **23 passed (23)**；Tests **247 passed (247)**；Duration ~34s |
| `npx tsc --noEmit` | 0 | 无类型错误 |
| `npm run lint` | 0 | ESLint 无告警 |
| `npm run build:chrome` | 0 | `dist/chrome` 构建成功，content.js 356.04 kB / popup.js 104.82 kB |
| `npm run build:firefox` | 0 | `dist/firefox` 构建成功，体积与 chrome 一致 |

说明：基线（工程师交付态）为 22 文件 / 215 用例全绿；加入 QA 独立用例 32 例后为 23 文件 / 247 用例全绿。第一轮 QA 自修前曾出现 1 次 tsc 报错（测试文件内 `typeof vi.spyOn<...>` 实例化泛型写法不被 TS 接受，退出码 2），属测试代码类型问题、不影响运行期，已由 QA 修正为 `interface OnMessageSpyLike` 后 tsc 恢复 0；同时修正 C2 用例中误将 username 移出容器导致的“虚假通过”（详见第 6 节）。

---

## 3. 根因与修复的独立复核（fresh eyes）

### 3.1 根因验证（读码 + git diff 对照）

`git diff HEAD` 显示本次仅改动 3 个文件：`src/content/index.ts`、`src/content/save-fields.ts`、新增 `tests/content-login-click.test.ts`。核对修复前 `ContentController.start()` 仅注册了 `document` 的 `submit` 捕获监听；JS/AJAX 登录按钮点击不派发标准 submit 时，`handleSubmit` 永不执行 → 不提取候选、不暂存、不弹浮层。这与“有验证码框、有 🔐 注入图标（内容脚本正常、已解锁）、每次都不弹”的现场证据一致。

### 3.2 修复点与复核结论

| 修复点 | 复核结论 |
| --- | --- |
| `start()` 新增 document `click` 捕获监听（先于 submit） | ✅ 存在且为捕获阶段，能覆盖不派发 submit 的 JS 登录 |
| `asLoginButton()` 识别登录按钮 | ✅ 覆盖 `button[type=submit]`、`input[type=submit/image]`、文案/aria-label/value/title/id/name/class 含 login/sign in/登录/登入；排除 signup/register/改密/找回；排除插件浮层自身按钮（shadow DOM 中事件 target 被 retarget 到 `[data-pv-overlay]` host） |
| `resolveLoginScope()` 无 form 时向上找最小含密码框容器（≤8 层） | ✅ 边界用例验证：第 8 层内可定位、第 9 层保守跳过 |
| `handleClick()` / `handleSubmit()` 统一走 `tryStageCandidate()` | ✅ 两条路径共用暂存链；B5/Q2 抑制在任何 IPC 前完成 |
| 300ms 凭据键去重（域::小写用户名::密码指纹） | ✅ 双触发 STAGE 恰好 1 次；窗口内重复点击仅 1 次；窗口过期/密码变化可再次暂存 |
| `save-fields.ts` 验证码框排除（VERIFICATION_CODE_PATTERN / isVerificationCodeInput） | ✅ 偏好路径与回退路径均排除；验证码值不进候选用户名、不进浮层、不进 STAGE 载荷 |
| `SaveCandidate.form: HTMLFormElement → Element` | ✅ 类型泛化不影响既有调用方（`tsc` 全绿；源码中 `.form` 仅作赋值与传入泛化后的 scope，无 `HTMLFormElement` 专属操作；旧签名 `shouldSkipForm` / `extractSaveCandidate` 保留并委托新版本） |

**未发现靠放宽断言“修复”的痕迹**：工程师新增测试断言为正向行为断言（弹窗、用户名正确、验证码不出现、STAGE 次数），未弱化既有断言；既有 204 用例未改动仍全绿。

---

## 4. 真实登录页结构验证证据（核心）

QA 独立测试 `tests/qa-login-click-wattsmonitor.test.ts` 按现场截图建模，非理想化 form：

- 用户名框：`type=text`、`placeholder="Username"`，**无 name/id/autocomplete 类登录标识**（A1）
- 密码框：`type=password`
- 验证码框：`type=text`、`name=verificationCode`、`placeholder="Verification Code"`，**紧邻密码框**（A1 置于密码后，A2 置于密码前）
- 登录按钮：`<button type="button">Login</button>`，**无 form / JS 处理不派发 submit**（用例内断言 `submitted === false`）

关键断言与实际结果：

1. **A1**：点 Login 后保存浮层出现；浮层文本包含正确用户名 `watts-user-01`；**不含**验证码占位值、不含明文密码；STAGE 载荷 `username === 'watts-user-01'`、`password === 明文`（唯一一次含明文 IPC，符合设计）、**序列化后不含验证码值**；`document.body.innerHTML` 不含明文密码。
2. **A2**：用户名无任何标识、验证码紧邻密码之前时，回退路径仍选对用户名，验证码不被误当用户名。
3. B1 参数化 12 种登录按钮识别形态全部弹窗；B2 纯图标按钮不误识别；B3 5 种非登录按钮（Sign up / Register / Forgot / Change password / 找回密码）均不弹；B4 点插件浮层自身按钮不产生第二次 STAGE。
4. C1 click+submit 双触发 STAGE 恰好 1、浮层恰好 1、保存后条目恰好 +1 且不重复；C2 B5 填充后不误弹；C3/C4/C5 300ms 去重窗口与凭据键敏感性正确。
5. D1 Q2 忽略后不再弹；D2 Q1 未解锁静默、不发 STAGE、不弹浮层。
6. E1 多密码框保守跳过；E2/E3 8 层深度边界正确；F1 标准 form submit 无回归。

---

## 5. 安全红线复核

| 红线 | 复核结果 |
| --- | --- |
| 明文只在 STAGE 一次 IPC | ✅ `save-prompt.ts` `stage()` 为唯一含明文 IPC；`messages.ts` 注释与类型确认 STAGE 是唯一 `password` 字段；`background/index.ts` STAGE 收到后立即 `sealForPending` 并将局部变量 `password=''` |
| 暂存密文 | ✅ `pending-store.ts` 仅持有 `sealedPassword`（AES-GCM 密文），Map 内存态 |
| 不落盘 / 不联网 / 不进 DOM / 不写日志 | ✅ pending 不写 storage；源码 grep 无 `fetch`/`XMLHttpRequest`/`WebSocket`/`sendBeacon`/`eval`/`new Function`/`innerHTML` 赋值（仅 `logger.ts`/`ErrorBoundary.tsx` 有 console，且 logger 生产关闭、`SENSITIVE_KEYS` 脱敏）；浮层仅 `textContent` 写掩码长度（A1 断言明文不进 DOM/浮层） |
| 三存储键 | ✅ `constants.ts` 仅 `pv.meta` / `pv.data` / `pv.settings` |
| 消息协议零新增 | ✅ 本轮改动未触及 `constants.ts`/`messages.ts`；PENDING 三消息为既有协议 |
| 不新增权限 / host_permissions | ✅ 双 manifest（源码与 `dist/*/manifest.json`）均 MV3、`<all_urls>` content_scripts、permissions 仅 `storage/alarms/activeTab/scripting`、零 `host_permissions` |
| KDF 600k + AES-GCM | ✅ `KDF.ITERATIONS=600000`、`PBKDF2-SHA256`；`CIPHER.ALG=AES-256-GCM`、128-bit tag；`crypto.ts` 实现一致 |
| B7 与填充浮层互斥 | ✅ 既有 `content-b7-mutex-regression.test.ts` 覆盖（保存浮层出现后填充面板保持隐藏、明文不进 DOM），本轮全绿 |

---

## 6. 问题清单与路由

| # | 问题 | 类型 | 处理 | 路由 |
| --- | --- | --- | --- | --- |
| 1 | QA 独立测试 C2 初版误把 username 移出容器，导致“不弹”是因缺用户名而非 B5（虚假通过） | 测试代码 bug | QA 自修：username 保留在容器内并显式赋值，使 B5 成为唯一抑制原因；复跑相关用例全绿 | QA（自修） |
| 2 | QA 独立测试 `OnMessageSpy` 类型别名用 `typeof vi.spyOn<...>` 实例化泛型，tsc 报 TS2344（退出码 2） | 测试代码 bug | QA 自修：改为 `interface OnMessageSpyLike { mock: { calls: unknown[][] } }`；tsc 恢复 0 | QA（自修） |
| 3 | 源码缺陷 | — | 未发现 | — |

**源码 Bug：无。最终路由判定：NoOne。** 测试轮次：Round 1（写测试 + 运行 + 分析，自修 2 处测试 bug）→ Round 2（完整回归 247/247 + tsc/lint/build 全绿）收尾，符合最多 2 轮约束。

---

## 7. 测试覆盖统计

- 总用例：247（QA 独立新增 32）
- 覆盖类别：真实页面结构（2）、按钮识别边界（12+1+5+1=19）、双触发去重与窗口（5）、Q1/Q2 抑制（2）、作用域边界（3）、标准流程回归（1），其余为既有套件
- 估算覆盖：登录 click 兜底主路径与关键错误/边界路径均覆盖；重点路径达 meaningful coverage

---

## 8. 需用户在真实浏览器手工验证的步骤（沙箱无 GUI，未实测）

> 说明：以下为真实浏览器 unpacked 加载与线上网页点击实测，本沙箱无浏览器 GUI，如实标注为“需用户手工验证”，未声称已执行。

### 8.1 准备
1. 从 `dist/chrome`（Chrome/Edge）或 `dist/firefox`（Firefox）加载 unpacked 扩展：`chrome://extensions` → 打开开发者模式 → “加载已解压的扩展程序” → 选择 `dist/chrome`。
2. 打开 popup，首次设置主密码并解锁（确认 🔐 图标出现在密码框旁 = 内容脚本正常、已解锁）。

### 8.2 WattsMonitor 那种“验证码页 + JS 登录”验证（重点）
1. 访问 `dev.hivewallbox.cn` 登录页（或任一含“Verification Code”验证码框 + `<button type=button>` 风格 JS 登录的页面）。
2. 在用户名框输入账号、密码框输入密码；**验证码框可留空或随便填**（不应影响保存判断）。
3. 点击页面自带的 Login 按钮（不是插件图标）。
4. **预期**：密码框旁弹出“🔐 本地保险箱 · 是否保存此密码？”浮层，显示的用户名是刚输入的用户名，**不是验证码值**；密码显示为圆点掩码，无明文。
5. 点“保存” → 打开 popup 确认新增一条该站点条目、用户名正确、密码可解锁查看；刷新页面再次登录后不应重复弹（同凭据短窗口去重）。

### 8.3 标准 form 网站回归
1. 打开一个使用标准 `<form>` + `type=submit` 的登录页，登录后确认仍弹保存提示（无回归）。

### 8.4 抑制路径
1. 用插件 🔐 自动填充凭据后点登录：预期**不弹**保存提示（B5）。
2. 对某站点点“忽略”后，短时间内同账号再次登录：预期**不弹**（Q2）。
3. 锁定保险箱后点登录：预期**静默不弹**（Q1）。

若 8.2 在真实浏览器仍不弹，请记录：浏览器与版本、页面 URL（可脱敏）、登录按钮的 HTML 片段（`type`/文案/`form` 归属）、控制台是否有扩展报错，回传以便定位。
