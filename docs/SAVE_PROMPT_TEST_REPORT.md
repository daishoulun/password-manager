# 保存提示增量功能测试报告（v1.1）

| 项目 | 内容 |
|------|------|
| 测试对象 | 登录表单 submit 时网页内浮层提示「是否保存/更新密码」 |
| 测试角色 | 严过关（Yan）· QA 工程师（独立 fresh-eyes 复核） |
| 日期 | 2026-12-11 |
| 依据文档 | `docs/INCREMENT_PRD_SAVE_PROMPT.md`、`docs/INCREMENT_ARCH_SAVE_PROMPT.md` |
| 最终路由判定 | **NoOne**（源码未发现 Bug；1 个测试代码 Bug 已由 QA 自行修复） |
| 测试轮次 | 2 轮（Round 1 发现问题并修复，Round 2 全量回归通过） |

## 一、执行摘要

| 指标 | 结果 |
|------|------|
| 全量用例（Round 2） | **164 / 164 通过（100%）**，16 个测试文件，0 失败 |
| Round 1 全量用例 | 112 / 113 通过，1 个失败（判定为测试代码 Bug，已修复） |
| QA 新增用例 | 51 个（字段边界 28 + 流程/状态机 10 + 安全静态 13），全部通过 |
| 源码改动需求 | **无**。工程师实现未发现功能性或安全性缺陷 |
| 浏览器 GUI 实测 | 沙箱无真实浏览器 GUI，**未执行**，见第六节手工验证步骤 |

## 二、命令与真实退出码

| 命令 | 轮次 | 退出码 | 摘要 |
|------|------|--------|------|
| `npm test` | Round 1 | 1 | 13 文件 / 113 用例，1 失败（见问题清单 P1） |
| `npm test` | Round 2 | 0（日志判定） | 16 文件 / 164 用例全通过，FAIL 行数 0；工具输出曾被用户隐私拒绝共享，QA 仅从日志提取非敏感摘要，未查看/复述被拒内容 |
| `npx tsc --noEmit` | Round 1 / Round 2 | 0 / 0 | 无类型错误 |
| `npm run lint` | Round 1 / Round 2 | 0 / 0 | 无 ESLint 错误或警告 |
| `npm run build:chrome` | Round 1 / Round 2 | 0 / 0 | 663 modules transformed，构建成功 |
| `npm run build:firefox` | Round 1 / Round 2 | 0 / 0 | 663 modules transformed，构建成功 |

> 说明：Round 2 的全量 `npm test` 工具回传被隐私策略拦截，QA 按用户要求未查看/复述/绕过被拒内容，改用非敏感摘要（通过数/文件数/FAIL 行数）确认结果。

## 三、测试构成与覆盖

### 3.1 既有用例（工程师交付）

- 核心层、加密、域名、后台、弹窗、内容脚本回归：62 个（历史基线）。
- 新功能用例：44 个（`save-fields` 20 + `save-overlay` 8 + `save-prompt` 9 + `save-integration` 5，按实际文件统计）。
- 其中 `save-integration` 为真实 `BackgroundController` + 内存宿主适配器 + 真 `SaveOverlay` 端到端链路，覆盖新增/更新/未解锁/忽略/脱敏。

### 3.2 QA 新增边界用例（51 个）

| 文件 | 数量 | 覆盖重点 |
|------|------|----------|
| `tests/qa-save-fields-edge.test.ts` | 28 | email 型用户名；`current-password webauthn` 多 token；`new-password` 多写法与分词；密码框在用户名框之前；5 位置兜底边界；`display:none` 隐藏输入框/确认密码框跳过；表单作用域；signup/register/reset/forgot/recover 各类否定信号；login/signin 正常登录页不误杀；`www.example.com`≡`example.com`；`evil-example.com` 不匹配；多级公共后缀；多条同账号按 `updatedAt` 取最近；忽略键大小写；掩码非整数/NaN/Infinity；指纹与 5 秒抑制边界 |
| `tests/qa-save-flow-edge.test.ts` | 10 | 5 次并发 submit 只走一条流程/一个浮层；忽略后会话内不再提示且新控制器（模拟刷新）恢复；`MATCH_ENTRIES` 迟到响应被 flowId 守卫丢弃；`LOCKED`/`VALIDATION_ERROR` 写失败终态清理且回调不再产生消息；浮层视图不含 `password` 字段；真 `SaveOverlay` ShadowRoot 只含掩码；10 秒超时/外部点击/内部点击/保存/忽略各关闭路径与回调语义 |
| `tests/qa-save-security.test.ts` | 13 | 5 个内容脚本模块零 `fetch`/XHR/sendBeacon/WebSocket/`console`/logger/`innerHTML=`/insertAdjacentHTML/`chrome.*`/`browser.*`/Web Storage/`storageSet`；消息协议仅复用既有四条；解密前仅 600k PBKDF2-SHA256 + AES-256-GCM v1；三存储键；源码与两版构建 manifest 均无 `host_permissions`，权限列表未增加，内容脚本仍 `<all_urls>`，MV3 |

全部夹具仅使用 `TEST_PLACEHOLDER_*` 占位串。

## 四、安全红线验证结论

| 红线 | 结论 | 证据 |
|------|------|------|
| 明文不进 DOM / ShadowRoot | 通过 | `SaveOverlay` 只接收 `maskedLength`，`maskPassword()` 生成等长掩码点；`root.innerHTML`/`document.body.innerHTML` 断言不含占位密码串；所有文本经 `textContent` 写入 |
| 明文不落盘 / 存储仅三键 | 通过 | 保存后 `pv.data` 为 `AES-256-GCM` 密文载荷，序列化后不含明文；存储键仅 `pv.meta`/`pv.data`/`pv.settings`；未解锁提交零写消息、零新增键 |
| 零联网 / 零日志 | 通过 | 5 个内容脚本模块静态扫描无网络 API、无日志 API；manifest 无 `host_permissions`、无网络权限 |
| 未解锁静默跳过 | 通过 | 未初始化/未解锁只发 `VAULT_STATUS`，零浮层、零写消息、候选明文引用清空 |
| 注册/改密/搜索零误触发 | 通过 | `new-password`、双密码框、signup/register/reset-password/forgot/recover 信号均跳过；搜索页无密码框跳过；正常登录页 `login`/`signin`/`Sign In` 不误杀 |
| 更新不重复 / 大小写不敏感 | 通过 | 同域同用户名（忽略大小写）走 `UPDATE_ENTRY` 仅 patch password，条目数不变；不同账号走 `CREATE_ENTRY` |
| evil-example.com 不误匹配 | 通过 | `pickUpdateTarget` 以可注册域精确比较，`evil-example.com` 不命中 `example.com` |
| 权限与双浏览器兼容 | 通过 | Chrome MV3（service_worker）与 Firefox MV3（background scripts）双构建成功；权限列表未变；内容脚本 `<all_urls>`；Shadow DOM 浮层两端同构 |
| 误报抑制 / 会话忽略 | 通过 | 填充指纹 5 秒窗口内提交被抑制；忽略键写入内存 Set，刷新（新控制器）恢复；重复 submit 只弹一次 |
| 导航/超时守卫 | 通过 | `flowId` 使迟到 `VAULT_STATUS`/`MATCH_ENTRIES` 响应不弹窗；10 秒超时、外部点击、`pagehide` 均清空明文引用 |
| 改动面 | 通过 | `git status`/`git diff --stat` 确认源码仅 3 个既有内容脚本修改 + 2 个新增内容脚本模块；核心层/后台/UI/manifest 零改动；`.tmp-*` 文件未删除 |

## 五、问题清单与路由判定

### P1 — 测试代码 Bug（已由 QA 自行修复，路由：QA）

- 文件：`tests/save-integration.test.ts:201`（原断言 `expect(env.store.size).toBe(0)`）。
- 现象：Round 1 全量运行时失败（期望 0，实际 3）；单独运行该用例通过。
- 根因：基线 `core/vault.ts` 的异步 `persist()` 队列会把**上一个用例**的密文延迟写入新注入的内存存储适配器，导致本用例开始前存储已有三键。调用栈定位为 `VaultManager.persist() → writeStorage() → BrowserAPI.storageSet()`；属于测试夹具隔离问题，非本次增量源码缺陷。
- 修复：等待异步落定后对存储键做快照对比，并保留「零写消息」断言；未改动任何源码。Round 2 全量回归通过。

### P2 — 已知边界（非阻塞，非设计缺陷）

- 架构文档 3.5 的否定正则为 `sign-?up`，覆盖 `signup`/`sign-up`，不覆盖下划线变体 `sign_up`。按设计文档属预期范围，未判定为源码 Bug；真实站点若使用 `sign_up` 形式的注册表单 ID/name，需人工确认是否误弹（见手工验证步骤 6）。
- P1 需求（`REQ-S09` 保存结果 toast、`REQ-S10` SPA/无 form 回退、`REQ-S11` 全局开关、`REQ-S12` 强度提示）不在本次 P0 实现范围，未纳入本次验收。

### 最终路由判定

**NoOne** —— 源码零缺陷，无需回退工程师；测试代码问题已自行修复并完成两轮回归。按最大 2 轮规则结束测试。

## 六、需用户真实浏览器手工验证（沙箱无 GUI，未执行）

> 以下为**待用户执行**的步骤，QA 未声称完成。

**Chrome**

1. 在项目根目录运行 `npm run build:chrome`；打开 `chrome://extensions`，开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `dist/chrome`。
2. 打开插件 popup 设置主密码并解锁；准备一个本地测试登录页（表单含 `<input name="username">` 与 `<input type="password" name="password">`，并在 `submit` 上 `preventDefault()` 防止跳转）。
3. 输入测试用账号与占位串口令并点击登录：应弹出锚定密码框的浮层，文案「是否保存此密码？」，密码行显示与真实长度等长的 `•••`，不含明文；同屏只有一个浮层。
4. 点「保存」→ 浮层立即消失；打开 popup 应看到新条目。DevTools → Application → Extension Storage 只有 `pv.meta`/`pv.data`/`pv.settings` 三键，`pv.data` 中无明文；Network 面板零请求。
5. 同站点用大小写不同的同一用户名（如 `ALICE`）输入另一占位口令提交：应显示「更新已保存的密码？」且按钮为「更新」；确认后条目总数不增加，仅密码变更。
6. 在注册页（`autocomplete="new-password"` 或双密码框）、改密页、重置密码页、忘记密码页、纯搜索页分别提交：应零浮层。另建议用 `sign_up` 这类下划线命名的注册表单 ID/name 额外确认（见 P2）。
7. 点「忽略」后同账号再次提交：本次页面会话不再弹；刷新页面后再次提交：浮层恢复。
8. 插件自动填充后 5 秒内立即提交：应被误报抑制，不弹浮层。
9. 锁定保险箱后提交：零浮层；浮层出现后等待 10 秒或点击浮层外部：自动消失。
10. 正常登录页（表单 id 含 `signin`、按钮文案 `Sign In`）应正常弹提示，不被误杀。

**Firefox**

11. 运行 `npm run build:firefox`；打开 `about:debugging` →「此 Firefox」→「加载临时附加组件」→ 选择 `dist/firefox/manifest.json`，重复步骤 3–7 的关键路径（保存、更新、忽略、注册页跳过、未解锁静默）。

## 七、结论

工程师实现的保存提示增量功能在 P0 范围内**通过全部 164 个自动化用例、类型检查、lint 与双浏览器构建**；安全红线（零明文落盘/入 DOM、零联网、三键存储、权限最小化、未解锁静默、注册改密跳过、同域同账号更新、恶意相似域不匹配）均有自动化证据。剩余工作仅为**用户侧真实浏览器手工验证**与 P1 可选增强。
