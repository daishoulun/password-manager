# Popup 白屏 BugFix 回归测试报告

- 验证人：严过关（Yan）· QA 工程师
- 验证方式：独立 fresh-eyes 回归（不采信工程师自报结论）
- 验证日期：2026-12-11
- 项目：`C:/Users/97010/WorkBuddy/2026-12-11-14-01-42/password-vault/`

## 1. 结论摘要

| 项目 | 结果 |
| --- | --- |
| 根因是否已被证明修复 | **是**（源码路径 + 隔离测试双重证明） |
| 最终路由判定 | **NoOne**（无源码 Bug，无需回退工程师） |
| 测试轮次 | 2 轮（第 1 轮发现 2 个测试代码 Bug，QA 自修；第 2 轮全绿） |
| 最终用例数 | **70/70 通过**（9 个测试文件），退出码 0 |
| 零联网红线 | 未破（dist 全量 grep 零命中，manifest 无 host_permissions） |
| 真实 Chrome GUI 实测 | **未做**（沙箱限制，需用户手工验证） |

## 2. 独立执行命令与真实输出

| 命令 | 退出码 | 关键输出 |
| --- | --- | --- |
| `npm test`（基线，修复后未加新测试） | 0 | `Test Files 7 passed (7)`；`Tests 58 passed (58)` |
| `npx tsc --noEmit` | 0 | 无输出 |
| `npm run lint` | 0 | 无告警 |
| `npm run build:chrome` | 0 | `✓ 663 modules transformed`；`✓ built in 5.37s` |
| `npm run build:firefox` | 0 | `✓ 663 modules transformed`；`✓ built in 5.04s` |
| `npm test`（第 1 轮，新增 QA 用例） | 1 | `Tests 2 failed / 68 passed (70)` — 均为 QA 测试代码断言错误 |
| `npm test`（第 2 轮，自修后） | 0 | `Test Files 9 passed (9)`；`Tests 70 passed (70)`；耗时 9.65s |
| `npx tsc --noEmit`（第 2 轮） | 0 | 无输出 |
| `npm run lint`（第 2 轮） | 0 | 无告警 |

说明：验证过程中有一次工具原始输出被用户隐私决策拒绝共享（用户明确选择 Reject）。该原始输出未被查看、未被复述，也未尝试绕过；相关结论仅使用可见源码、退出码与聚合统计行得出。

## 3. 根因验证（核心回归断言）

### 3.1 源码路径审查

| 检查点 | 文件 / 行号 | 结论 |
| --- | --- | --- |
| 模块顶层不再调用 connect | `src/ui/popup/main.tsx:9-22` | 通过。顶层只有 `installGlobalErrorFallback('popup')` 与 `mountApp(...)`；`PopupRoot` 内调用 `useKeepAlive()` |
| connect 位于渲染之后 | `src/ui/hooks/useKeepAlive.ts:11-28` | 通过。`BrowserAPI.connect(KEEP_ALIVE_PORT)` 位于 `useEffect` 内，effect 在 DOM 提交后执行 |
| connect 绝不抛错 | `src/core/browser.ts:228-242` | 通过。无 adapter / 无 `runtime.connect` 返回 `null`；`runtime.connect()` 调用被 `try/catch` 包裹，异常一律降级为 `null` |
| 全项目唯一 connect 调用点 | Grep `BrowserAPI.connect` in `src/` | 通过。仅 `useKeepAlive.ts:17` 一处，无其它模块顶层调用 |
| 全局兜底不回显敏感信息 | `src/ui/bootstrap.tsx:22-59,70-95` | 通过。`errorType()` 只取 `error.name`；固定中文文案；`pv-error-fallback` 去重；兜底自身再 try/catch |
| 渲染异常兜底 | `src/ui/components/ErrorBoundary.tsx:43-75` | 通过。`getDerivedStateFromError` + `componentDidCatch` 只记录 `error.name` 与组件栈，提供「重新加载页面」按钮 |
| options 入口同步接入 | `src/ui/options/main.tsx:8-17` | 通过。与 popup 使用同一 `mountApp` / `installGlobalErrorFallback` |

### 3.2 新增隔离测试（QA 补写，12 例）

文件：`tests/popup-regression.test.ts`（8 例）、`tests/browser-adapter-regression.test.ts`（5 例）中的关键断言，以及原有 4 例工程师用例。

- **比原 bug 更极端的前提**：用 `vi.spyOn(BrowserAPI, 'connect')` 强制 `connect` 自身同步抛出任意异常（原代码场景只是内部抛错），然后动态 import popup 入口。断言 `#root.innerHTML` 非空、`textContent` 含真实应用文案（「本地密码保险箱」/「正在检查保险箱状态」）、`pv-error-fallback` 不存在，且 connect 确实被调用过（证明 effect 尝试过保活但被隔离）。**这证明的是"页面真的渲染出来了"，而非仅仅"函数返回 null"。**
- options 入口同理：`connect` 抛错 + `sendMessage` 同步抛错双重故障下，设置页仍显示「本地密码保险箱 · 设置」，无兜底页。
- ErrorBoundary：子组件抛出含 `TEST_PLACEHOLDER_PWD_001` 的异常后，页面显示 `role="alert"`、`popup加载失败`、`错误类型：Error` 与重载按钮；页面文本与组件自身日志均不含该占位串。
- 边界路径：`#root` 缺失时显示「找不到popup挂载点」且不输出应用内容；重复 `mountApp` 不产生兜底且内容保留；`unhandledrejection` 与 `window error` 在挂载点为空时显示兜底且不回显 reason。
- 延迟探测：宿主未就绪且未注入适配器时，存储 API 以 Promise 拒绝降级、`connect` 返回 `null`；全局宿主延迟出现后自动探测恢复存储读取与长连接；显式注入 `null` 后不再自动探测（测试隔离语义保持）。

### 3.3 第 1 轮失败分析与自修

- 失败用例：`宿主 runtime.connect 抛错时...`、`宿主不提供 connect 时...`
- 现象：期望 `null`，实得一个 Port 对象。
- 判定：**测试代码 Bug（QA 自修）**。源码 `resolveAdapter()` 设计上会缓存首次探测到的 adapter，测试在模块求值后改写 `globalThis.chrome` 不会触发重新探测；这是正确的缓存语义，不是源码缺陷。
- 修复：改用 `setBrowserAdapter(adapterWithConnect(...))` 显式注入来模拟 connect 抛错/缺失，第 2 轮全绿。未修改任何源码。

## 4. 产物验证（红线检查）

| 检查项 | Chrome | Firefox |
| --- | --- | --- |
| `popup.html` / `options.html` 资源引用 | 全部 `./assets/...` 相对路径 | 全部 `./assets/...` 相对路径 |
| `src|href="/assets/..."` 绝对根路径 | 0 命中 | 0 命中 |
| `manifest.json` 含 `host_permissions` | 无 | 无 |
| `permissions` | storage / alarms / activeTab / scripting | 同左 |
| `fetch(` / `XMLHttpRequest` / `WebSocket` / `eval(` / `new Function(` / `sendBeacon` | 0 命中 | 0 命中 |
| HTML CSP | `connect-src 'none'`、`script-src 'self'` | 同左 |
| 与对端产物一致性 | popup.html / options.html / 3 个 JS / 1 个 CSS 的 SHA-256 前 16 位逐一相同 | 同左 |

补充：`vite.config.ts:73-78` 的 `base: './'` 生效；`modulePreload.polyfill: false` 生效（产物中 `<link rel="modulepreload">` 是浏览器原生标签，不是 JS `fetch()` 调用，且指向扩展内相对资源，不破零联网约束）。

Firefox 一致性：两版 HTML 与全部前端 JS/CSS 产物哈希完全一致，仅 manifest 的 background 形式（`scripts` vs `service_worker`）与 gecko 配置不同，因此同源码行为一致。

## 5. 已知限制

1. **未做真实浏览器 GUI 实测**：沙箱环境无法将扩展可靠装入真实 Chrome/Firefox 并点击工具栏图标，故"加载后 popup 不再白屏"的最终用户态结论需用户手工确认（见第 6 节）。本报告不虚构该项结果。
2. 项目根目录仍有工程师留下的 `.tmp-*` 临时文件（用户此前拒绝删除）。本次验证未删除、未改动这些文件。
3. 一次工具原始输出被用户隐私决策拒绝共享，本报告未复述其内容；已用退出码与聚合统计完成验证。
4. JS 单元测试中的"挂载成功"基于 jsdom + React 18 `act`，能证明模块求值与 React 渲染不被 connect 异常中断，但不能替代真实扩展页面的脚本加载链路验证。

## 6. 用户手工验证步骤（请在真实浏览器执行）

1. 打开 `chrome://extensions`，开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择 `password-vault/dist/chrome` 目录。
3. 若此前已加载过，先点击该扩展的「重新加载」图标，再点击工具栏中的扩展图标。
4. 预期：popup 立即显示应用界面（未初始化时显示「首次使用，请设置主密码」；已初始化且锁定时显示解锁页），**不再是一片空白**；反复打开/关闭 3 次均正常。
5. 点击 popup 内「在独立页面打开设置」（或进入扩展详情页打开设置页），预期设置页正常显示，不白屏。
6. 在任意网页打开开发者工具 → Network 面板，刷新 popup 与设置页，预期无任何外部网络请求（`connect-src 'none'` 生效）。
7. Firefox：打开 `about:debugging#/runtime/this-firefox` → 「临时载入附加组件」→ 选择 `dist/firefox/manifest.json`，重复步骤 3-6。
8. 若仍出现空白：请记录扩展详情页「错误」按钮中的报错文本（不要贴出任何真实口令），并反馈给开发团队。

## 7. 路由判定

**NoOne**。理由：

- 最终 70/70 用例通过，`tsc` / `lint` / 双构建均退出码 0；
- 第 1 轮的 2 个失败已确认为 QA 测试代码断言错误并自修，源码无需改动；
- 未发现任何源码 Bug，无需回退工程师（Engineer）；
- 未发现需要继续第 3 轮的未解决问题（2 轮硬上限内收敛）。
