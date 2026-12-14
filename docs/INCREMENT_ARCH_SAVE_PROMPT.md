# 增量系统设计 + 增量任务分解 — 登录提交「是否保存密码」提示（v1.1）

| 项目 | 内容 |
|------|------|
| 文档类型 | 增量架构设计（Increment Architecture）+ 增量任务分解 |
| 项目代号 | `local_password_vault_extension` |
| 版本 | v1.1（基于已交付 v1.0） |
| 输入 | 增量 PRD `docs/INCREMENT_PRD_SAVE_PROMPT.md` + 主理人齐活林拍板的 Q1/Q2/Q3 + v1 架构 `docs/ARCHITECTURE.md`（771 行，已完整读取） |
| 作者 | 高见远（Gao）· 架构师 |
| 下游 | 工程师按第 8 节任务编码；QA 按第 7/9 节用例验证 |
| 已确认触发时机 | 网页登录表单 `submit` 瞬间（捕获阶段） |
| 已确认提示位置 | 网页内 Shadow DOM 浮层，复用现有填充浮层风格 |

> 本文是本次增量**编码的唯一技术依据**。所有行级落点均基于当前实际源码（2026-12-11 版本），行号用于定位，实现时以函数名为准。

---

# Part A：增量系统设计

## 1. 实现方案

### 1.1 变更边界（最重要的约束）

本次增量是**内容脚本侧的局部增强**。以下文件/模块**零改动**，工程师不得修改：

| 零改动对象 | 原因 |
|-----------|------|
| `src/core/messages.ts` | 现有 `VAULT_STATUS → MATCH_ENTRIES → CREATE_ENTRY / UPDATE_ENTRY` 四条消息已完备，无需新增 type / payload / data 映射 |
| `src/core/constants.ts` | 消息类型、错误码、KDF/CIPHER 常量不变；增量常量是内容脚本内部契约，放 `src/content/save-fields.ts`（见 3.5） |
| `src/core/types.ts` | `VaultEntry / EntrySummary / VaultStatus / EntryInput / EntryPatch` 全部复用；新增类型只在内容脚本内部定义 |
| `src/core/vault.ts`（VaultManager） | 加密写入链路原样复用；`createEntry` 会做字段校验与 `normalizeHost`，`updateEntry` 只 patch password |
| `src/background/index.ts` | 消息路由已覆盖全部所需 type；无需新增 case |
| `src/core/crypto.ts` / `browser.ts` / `domain.ts` | 纯工具原样 import |
| `src/manifest.ts` / `vite.config.ts` / `package.json` / `tsconfig.json` | 不新增依赖、权限、host_permissions、入口；新模块由 `src/content/index.ts` import 后自动打进同一 IIFE |
| `storage keys` | 仍只有 `pv.meta` / `pv.data` / `pv.settings`；忽略集合只在内容脚本内存 |

**净变更面**：新增 2 个内容脚本模块 + 修改 3 个内容脚本文件 + 新增/扩充测试。详见第 2 节。

### 1.2 核心技术难点与对策

| # | 难点 | 对策 |
|---|------|------|
| D1 | 页面可能 `preventDefault()` 或自有 submit 处理，仍需捕获 | `document.addEventListener('submit', handler, true)` **捕获阶段**监听；捕获阶段先于目标阶段与页面冒泡处理器，且 `preventDefault()` 不影响事件派发 |
| D2 | 注册页/改密页误弹（M2 要求误触发率 0） | `shouldSkipForm()` 多重否定信号：≥2 个可见密码框、`autocomplete` 含 `new-password`、表单/提交按钮含 `signup/register/change-password/reset-password/forgot` 特征、无用户名框、密码为空 |
| D3 | 「保存 vs 更新」必须 100% 准确且不产生重复条目 | Q3 算法：`registrableDomain` 相同 + 用户名忽略大小写精确相等；多条命中按 `updatedAt` 降序取最近一条；命中走 `UPDATE_ENTRY`，未命中走 `CREATE_ENTRY` |
| D4 | 明文不得进 DOM / 存储 / 日志 / 网络 | 明文只存在于 ①submit handler 局部变量 ②`SaveCandidate.password`（内容脚本内存字段）③`CREATE_ENTRY`/`UPDATE_ENTRY` 的 IPC payload。浮层只接收 `SavePromptView.maskedLength`（一个数字），`maskPassword()` 在浮层内按长度生成掩码点 |
| D5 | 插件填充导致的「已保存密码又被提示保存」误报（B5） | ①现有 `fill()` 只派发 `input/change`，不派发 `submit`（已满足）；②`fill()` 后记录 `LastFilledRecord`（域 + 用户名 + **密码指纹** + 时间戳），5 秒内提交值指纹匹配则抑制 |
| D6 | 填充浮层与保存浮层互斥、同页多表单、重复提交（B3/B7） | 内容脚本维护状态机 `idle → resolving → showing → saving → idle`；非 `idle` 直接丢弃新 submit；submit 时先 `hideAllFillOverlays()`；填充浮层打开前先 `savePrompt.dismiss()`；全局最多一个 `SaveOverlay` 实例 |
| D7 | 提交后立刻跳转，异步结果可能「迟到」弹窗（B9） | 单调自增 `flowId`：每个异步流程开始捕获 id，每次异步返回后校验 `flow !== this.flowId` 即丢弃；`pagehide` 时 `dismiss()` 并清除 `lastFilled` |
| D8 | Chrome MV3 IIFE + Firefox 行为一致 | 全部 DOM API 只用标准 Web API；Shadow DOM (`attachShadow({mode:'open'})`) 两浏览器一致；不触碰 `chrome.*`/`browser.*`（消息仍走 `requestVault`） |
| D9 | JS 字符串不可物理「清零」 | 按**解除引用**实现：所有终态（保存成功/失败/忽略/超时/外部点击/导航）同步执行 `finish()`，把 `candidate`、`updateTarget`、`overlay` 字段置 `null` 并销毁宿主节点；明文引用驻留时间 < 1 秒（见 5.3） |

### 1.3 submit 触发与字段提取策略

**监听落点**：`src/content/index.ts` → `ContentController.start()`，在现有 `this.detectForms()`（L183）**之前**插入：

```ts
document.addEventListener('submit', (event) => this.handleSubmit(event), true);
window.addEventListener('pagehide', () => {
  this.savePrompt.dismiss();
  this.clearLastFilled();
});
```

**`handleSubmit(event: SubmitEvent): void`**（新增私有方法）：

1. 取 form：`event.target instanceof HTMLFormElement ? event.target : (event.target as Element | null)?.closest('form')`；取不到直接 return。
2. 调用纯函数 `extractSaveCandidate(form, event.submitter, { href: window.location.href, title: document.title })`。
   - 传入 `href/title` 而非在函数内读全局，是为了单元测试无需 mock location（纯函数可测）。
3. 若为 `null`（各种跳过），return。
4. 先行抑制检查（**在任何 IPC 之前**）：
   - `matchesRecentFill(this.lastFilled, candidate, Date.now())` → 命中则清除记录并 return（B5）。
   - `savePrompt.ignored` 已含 `buildIgnoreKey(candidate.registrable, candidate.username)` → return（Q2）。
5. `hideAllFillOverlays()`（B7），再 `savePrompt.handleSubmit(candidate)`。

**`extractSaveCandidate()` 细则**（`src/content/save-fields.ts`）：

- `const inputs = Array.from(form.querySelectorAll('input'))` —— **严格限定 form 作用域**，不使用 `document.querySelectorAll`（B3）。
- `const visible = inputs.filter(i => isVisibleLike(i))`，可见性判定与现有 `isVisible()`（index.ts L31-34）同逻辑（新模块内复制一份纯函数，避免改动现有函数）。
- `passwordInputs = visible.filter(i => i.type === 'password')`。
  - `length === 0` → null。
  - `length >= 2` → null（REQ-S06 明确跳过；改密页/注册确认密码）。**不做 current-password 优选**，因为多密码框一律跳过；单框时该框即为提取目标，其 `autocomplete=current-password` 仅作日志外的一致性校验，不影响流程。
- 否定信号扫描（任一命中 → null）：
  - 任一 `input.autocomplete` 的**分词**匹配 `/new-password/i`（`new-password` 可能写成 `new-password webauthn`，必须分词）；
  - 任一 `input.autocomplete` 匹配 `/\b(signup|sign-up|registration|register)\b/i`；
  - `form.id`、`form.name`、`form.action`、各 input 的 `name`/`id` 匹配 `/(sign-?up|signinup|register|registration|change-?password|reset-?password|forgot|recover|update-?password)/i`；
  - `submitter`（`event.submitter`，可能为 `null`）的 `name`/`value`/`id` 命中上述同一正则。
  - ⚠️ 正则**不得**包含泛化的 `login|signin`，否则会误杀正常登录页。
- 用户名框：复用现有 `findUsernameInput` 的判定口径，但作用域限定为 `visible`：
  - 优先 `autocomplete` 含 `username`/`email` 或 `name`/`id`/`placeholder` 匹配 `/user|login|email|account|username/i` 的**文本类** input；
  - 其次取 `visible` 中位于密码框之前的最后一个文本类 input（≤5 个位置内）；
  - 文本类判定沿用 `isTextualInput()`（`text/email/tel/username/''`）。
- `username = usernameInput?.value.trim() ?? ''`，`password = passwordInput.value`；任一为空 → null（空密码会导致 `CREATE_ENTRY` 的 `VALIDATION_ERROR`，提前挡掉）。
- 构造 `domain = normalizeHost(href, true)`（punycode，作为 `CREATE_ENTRY.domain`），`registrable = registrableDomain(domain) || domain`。
- `siteName = buildSiteName(title, registrable)`：`title.replace(/\s+/g,' ').trim()` 非空则取之，否则取 `registrable`；最终 `.slice(0, 100)`（VaultManager 的 `validateEntryInput` 上限即 100，B8）。
- 返回 `SaveCandidate`（**含 password，永不进入浮层**）。

### 1.4 状态机、互斥与去重

```
                 submit 且通过所有跳过/抑制检查
  [idle] ──────────────────────────────────────────► [resolving]
    ▲                                                     │
    │                                    VAULT_STATUS / MATCH_ENTRIES
    │                                                     │
    │                              未解锁/忽略命中/异常 ───┤
    │                                                     ▼
    │                                                  [showing]  ← 浮层渲染（只含 maskedLength）
    │                                                     │
    │                            ┌────────────────────────┼──────────────────────┐
    │                       [保存]/[更新]                 [忽略]              超时/外部点击/pagehide
    │                            ▼                          ▼                          ▼
    │                         [saving]                   ignored.add(key)          （无存储）
    │                            │                          │                          │
    └────────────────────────── finish() ◄─────────────────┴──────────────────────────┘
                          （candidate=null, overlay=null, flowId++）
```

- `SavePromptController` 自身持有 `ignored: Set<string>`，页面会话内有效；内容脚本每次注入都会 new 出新控制器 → 刷新即清空（Q2，**不新增存储键**）。
- `state !== 'idle'` 时任何新 submit 直接丢弃 → 覆盖「同一次 submit 连点」「同页多表单连续提交」（B3/B4/S04）。
- 互斥（B7）双向保证：
  - submit：`ContentController.hideAllFillOverlays()` 隐藏所有 `FillOverlay` 的 panel（trigger 图标保留，不 `destroy`，避免破坏既有 `detectForms` 的 WeakSet 状态）；
  - 填充：`ContentController.injectTrigger()` 与 `openOverlay()` 入口第一行调用 `this.savePrompt.dismiss()`。

### 1.5 明文生命周期（端到端）

```
[表单 DOM value]
   │ extractSaveCandidate() 读取
   ▼
[candidate.password — 内容脚本函数局部变量 / SavePromptController.candidate 字段]
   │ ① 浮层只收 SavePromptView.maskedLength:number（不含字符串）
   │ ② 不写 DOM：showSavePrompt 内所有文本一律 textContent；掩码由 '•'.repeat(len) 生成
   │ ③ 不写日志：不调用 logger；不写 storage：无 storageSet
   ▼
[requestVault(CREATE_ENTRY|UPDATE_ENTRY, payload含password) → BrowserAPI.sendMessage → IPC]
   ▼
[BackgroundController.route → VaultManager.createEntry/updateEntry → CryptoService.encrypt → pv.data 密文]
   ▼
[finish() 同步解除所有内容脚本侧引用；<1s]
```

`lastFilled` 记录采用**密码指纹**而非原文（决策 D6）：`fingerprint = ${len}:${fnv1a(password)}`，5 秒内仅需判定相等，无需保留原文。故除 submit 局部变量与 `candidate` 外，内容脚本没有第三份明文副本。（PRD B5 字面写 `lastFilled={域,用户名,密码}+时间戳`；本设计语义等价且更安全，不引入任何新依赖。）

### 1.6 模块依赖方向

```mermaid
flowchart LR
    subgraph CTX["src/content/ (IIFE bundle)"]
        CI["index.ts<br/>ContentController<br/>捕获submit / 互斥 / lastFilled"]
        SP["save-prompt.ts<br/>SavePromptController<br/>状态机 / flowId / ignored"]
        SF["save-fields.ts<br/>纯函数: 提取 / 跳过 / 匹配 / 键 / 掩码"]
        OV["overlay.ts<br/>FillOverlay(既有) + SaveOverlay(新增)"]
        ST["styles.ts<br/>OVERLAY_CSS + SAVE_PROMPT_CSS"]
        CI --> SP
        CI --> OV
        CI --> SF
        SP --> SF
        SP --> OV
        OV --> ST
        SP --> MSG
    end
    subgraph CORE["src/core/ (零改动)"]
        MSG["messages.ts requestVault"]
        DM["domain.ts normalizeHost / registrableDomain"]
        TY["types.ts VaultStatus / EntrySummary / VaultEntry"]
    end
    SF --> DM
    SF --> TY
    MSG --> BG["background (零改动)"]
    BG --> VM["VaultManager + CryptoService (零改动)"]
    VM --> PV[("pv.meta / pv.data / pv.settings")]

    style CTX fill:#e8f5e9,stroke:#2e7d32
    style CORE fill:#fff4e6,stroke:#e65100
```

---

## 2. 改动文件清单

### 2.1 新增文件

| 文件 | 职责 | 关键导出 |
|------|------|----------|
| `src/content/save-fields.ts` | **纯逻辑层**：内部类型、内容脚本内部常量、表单提取/跳过判定、忽略键、更新目标判定、站点名、掩码、填充指纹匹配。只依赖 `@/core/domain` 与 `@/core/types`，不依赖任何浏览器 API（除可选默认参数读 `window/document`） | `SaveCandidate`, `SavePromptView`, `LastFilledRecord`, `SAVE_PROMPT_AUTO_DISMISS_MS` 等常量；`isVisibleLike`, `isTextualInputLike`, `shouldSkipForm`, `extractSaveCandidate`, `buildIgnoreKey`, `pickUpdateTarget`, `buildSiteName`, `maskPassword`, `fingerprintPassword`, `matchesRecentFill` |
| `src/content/save-prompt.ts` | **编排层**：`SavePromptController` 状态机，复用既有消息完成 status→match→create/update，管理 `ignored`/`flowId`/`candidate`，驱动 `SaveOverlay` | `SavePromptController`, `SavePromptDeps` |
| `tests/save-fields.test.ts` | 纯函数单测：提取、跳过信号、键格式、更新判定、站点名截断、掩码长度、指纹匹配 | — |
| `tests/save-prompt.test.ts` | 控制器单测：注入 mock `request` 与 mock overlay，覆盖三条主流程与终态清理 | — |
| `tests/save-integration.test.ts` | jsdom 端到端：构造真实 `<form>`，派发 `submit`，走 mock `BrowserAPI` 到 `VaultManager`，断言 `pv.data` 为密文且无明文 | — |

### 2.2 修改文件

| 文件 | 修改点（行级） | 职责增量 |
|------|---------------|----------|
| `src/content/index.ts` | ① L8-16 附近新增模块级 import 与 `LAST_FILLED_TTL_MS`；② 类字段区 L42-46 新增 `savePrompt`, `lastFilled`, `fillSuppressTimer`；③ `fill()` L159-170 末尾写入 `lastFilled` + 启动 5s 定时器；④ 新增 `handleSubmit()` / `hideAllFillOverlays()` / `isRecentFill()` / `clearLastFilled()`；⑤ `injectTrigger()` L98 与 `openOverlay()` L173 首行调用 `savePrompt.dismiss()`；⑥ `start()` L182 在 `detectForms()` 前注册捕获 submit + `pagehide`；⑦ `bootstrap()` 不变 | 把 submit 事件接入编排层，维护与填充浮层的互斥，维护填充抑制记录 |
| `src/content/overlay.ts` | 文件末尾（L125 之后）新增导出类 `SaveOverlay`；**`FillOverlay` 一行不改** | Shadow DOM 保存浮层：`showSavePrompt(view, handlers)` / `updatePosition()` / `dismiss()`，自动 10s 与外部点击关闭 |
| `src/content/styles.ts` | 文件末尾（L107 之后）新增导出常量 `SAVE_PROMPT_CSS`（追加式，不改 `OVERLAY_CSS` 任何字符） | 保存浮层专用 class，复用 `.pv-panel` 的圆角/边框/阴影/配色token |

### 2.3 明确零改动清单（复核用）

`src/core/messages.ts`、`src/core/constants.ts`、`src/core/types.ts`、`src/core/vault.ts`、`src/core/crypto.ts`、`src/core/browser.ts`、`src/core/domain.ts`、`src/background/index.ts`、`src/manifest.ts`、`vite.config.ts`、`package.json`、`tsconfig.json`、`vitest.config.ts`、`tests/setup.ts`、`tests/__mocks__/browser.ts`（仅复用，不修改）、`popup.html`、`options.html`、`src/ui/**`。

### 2.4 行级决策速查表（工程师直接照此改）

| 落点 | 决策 |
|------|------|
| `index.ts` L1-4 import 区 | 追加 `import { SavePromptController } from './save-prompt'`、`import { buildIgnoreKey, extractSaveCandidate, matchesRecentFill, type LastFilledRecord } from './save-fields'` |
| `index.ts` L42 类字段 | 追加 `private readonly savePrompt = new SavePromptController({ request: (t,p) => this.request(t,p), createOverlay: (anchor) => new SaveOverlay(anchor), onBeforeFillOverlay: () => this.dismissSaveOverlay() });` |
| `index.ts` L45 之后 | `private lastFilled: LastFilledRecord | null = null; private fillSuppressTimer: ReturnType<typeof setTimeout> | null = null;` |
| `index.ts` L167 后（`fill()` 内 `setNativeValue(passwordInput, ...)` 之后） | 写入 `lastFilled = { domain: registrableDomain(normalizeHost(location.href, true)), username: entry.username, fingerprint: fingerprintPassword(entry.password), at: Date.now() }`，并重挂 5s 定时器 |
| `index.ts` L98 `injectTrigger()` 首行 / L173 `openOverlay()` 首行 | `this.savePrompt.dismiss();` |
| `index.ts` L182 `start()` 首行 | `this.detectForms();` 之前注册 `document.addEventListener('submit', ..., true)` 与 `pagehide` |
| `overlay.ts` 末尾 | `export class SaveOverlay { ... }`，host tag = `pv-save-overlay`，同样带 `data-pv-overlay="true"` |
| `styles.ts` 末尾 | `export const SAVE_PROMPT_CSS = \`...\``；`SaveOverlay` 内 `style.textContent = OVERLAY_CSS + SAVE_PROMPT_CSS;` |

---

## 3. 数据结构与接口

### 3.1 类图（增量视角）

```mermaid
classDiagram
    direction LR

    class SaveCandidate {
        +HTMLFormElement form
        +HTMLInputElement passwordInput
        +HTMLInputElement usernameInput
        +string username
        +string password
        +string domain
        +string registrable
        +string siteName
    }

    class SavePromptView {
        +string mode
        +string site
        +string username
        +number maskedLength
        +string existingSiteName
    }

    class LastFilledRecord {
        +string domain
        +string username
        +string fingerprint
        +number at
    }

    class SaveFields {
        <<module: save-fields.ts>>
        +shouldSkipForm(form, submitter) boolean
        +extractSaveCandidate(form, submitter, ctx) SaveCandidate
        +buildIgnoreKey(registrable, username) string
        +pickUpdateTarget(entries, registrable, username) EntrySummary
        +buildSiteName(title, fallback) string
        +maskPassword(length) string
        +fingerprintPassword(password) string
        +matchesRecentFill(record, candidate, now) boolean
    }

    class SavePromptController {
        -Set~string~ ignored
        -SaveCandidate candidate
        -EntrySummary updateTarget
        -SaveOverlay overlay
        -string state
        -number flowId
        -Requester request
        -OverlayFactory createOverlay
        +handleSubmit(candidate) Promise~void~
        +dismiss() void
        -resolve(candidate, flow) Promise~void~
        -confirm() Promise~void~
        -ignore() void
        -finish() void
    }

    class SaveOverlay {
        -ShadowRoot root
        -HTMLDivElement panel
        -HTMLInputElement anchor
        -number dismissTimer
        +show(view, handlers) void
        +updatePosition() void
        +dismiss() void
        -render(view) void
        -close(reason) void
    }

    class SaveOverlayHandlers {
        +onSave() void
        +onIgnore() void
        +onDismiss() void
    }

    class ContentController {
        -SavePromptController savePrompt
        -LastFilledRecord lastFilled
        -FillOverlay[] overlays
        +detectForms() void
        +injectTrigger(input, username) Promise~void~
        +fill(passwordInput, usernameInput, entry) void
        +start() void
        -handleSubmit(event) void
        -hideAllFillOverlays() void
    }

    class FillOverlay {
        <<existing, unchanged>>
        +showMessage(text) void
        +showCandidates(entries, onPick) void
        +hide() void
        +updatePosition() void
        +destroy() void
    }

    class requestVault {
        <<module: core/messages.ts, unchanged>>
        +requestVault(type, payload) Promise~T~
    }

    class EntrySummary {
        <<existing>>
        +string id
        +string domain
        +string username
        +string updatedAt
    }

    class VaultStatus {
        <<existing>>
        +boolean initialized
        +boolean unlocked
    }

    SaveFields ..> SaveCandidate : produces
    SaveFields ..> SavePromptView : shape
    SaveFields ..> LastFilledRecord : shape
    SavePromptController --> SaveFields : uses pure helpers
    SavePromptController --> SaveOverlay : creates one at most
    SavePromptController ..> SaveOverlayHandlers : supplies
    SavePromptController ..> requestVault : 4 existing messages only
    SavePromptController ..> EntrySummary : reads candidates
    SavePromptController ..> VaultStatus : reads
    ContentController --> SavePromptController : owns and wires
    ContentController --> FillOverlay : existing
    ContentController ..> LastFilledRecord : 5s suppression
    SaveOverlay ..> SavePromptView : renders masked only
    SaveOverlay --> SaveOverlayHandlers : invokes
```

### 3.2 新增内部类型字段表

**`SaveCandidate`**（内容脚本内部，**含明文，绝不传给浮层**）

| 字段 | 类型 | 说明 |
|------|------|------|
| `form` | `HTMLFormElement` | `event.target` 对应的 form，用于作用域校验 |
| `passwordInput` | `HTMLInputElement` | 唯一可见密码框 |
| `usernameInput` | `HTMLInputElement \| null` | 用户名框；实际流程要求非 null（否则 extract 返回 null） |
| `username` | `string` | `trim()` 后的用户名，匹配与去重键均用它 |
| `password` | `string` | 明文，仅内存；终态解除引用 |
| `domain` | `string` | `normalizeHost(href, true)`，作为 `CREATE_ENTRY.domain` |
| `registrable` | `string` | `registrableDomain(domain) || domain`，用于 Q3 判定与忽略键 |
| `siteName` | `string` | `buildSiteName()` 结果，≤100 字符 |

**`SavePromptView`**（唯一传给它渲染层的数据，**不含任何明文**）

| 字段 | 类型 | 说明 |
|------|------|------|
| `mode` | `'create' \| 'update'` | 决定文案与按钮：「保存」/「更新」 |
| `site` | `string` | 展示用站点 = `candidate.registrable`（与线框 `example.com` 一致） |
| `username` | `string` | 展示用用户名 |
| `maskedLength` | `number` | **只传长度**，浮层用 `'•'.repeat(len)` 生成掩码点；DOM/ShadowRoot 不出现真实密码 |
| `existingSiteName` | `string \| undefined` | update 模式可展示「已有条目」提示，可选 |

**`LastFilledRecord`**（B5 抑制记录，**不含明文**）

| 字段 | 类型 | 说明 |
|------|------|------|
| `domain` | `string` | 填充时的 `registrable` |
| `username` | `string` | 填充条目的用户名 |
| `fingerprint` | `string` | `` `${len}:${fnv1a(password).toString(16)}` ``，非可逆 |
| `at` | `number` | `Date.now()`，5 秒窗口 |

### 3.3 复用消息与字段填法（消息协议零改动）

| 序 | `MESSAGE_TYPES` | payload（原样复用类型） | 读取 `data` | 关键填法 |
|----|----------------|------------------------|-------------|----------|
| 1 | `VAULT_STATUS` | `undefined` | `VaultStatus` | `initialized === false` 或 `unlocked === false` → **静默跳过**（Q1），不发后续消息、不渲染浮层 |
| 2 | `MATCH_ENTRIES` | `{ url: window.location.href }` | `{ entries: EntrySummary[] }` | background 已按 `settings.domainMatch` 调用 `matches()` 过滤；前端**再按 Q3 过滤一次**（防御，且 `subdomain` 模式下仍需可注册域相等） |
| 3a | `CREATE_ENTRY` | `{ entry: { siteName: candidate.siteName, domain: candidate.domain, username: candidate.username, password: candidate.password, notes: '' } }` | `{ entry: VaultEntry }` | `notes` 必须为空字符串；`domain` 传规范化后的 host（VaultManager 会再 `normalizeHost`）；不传 id/时间戳 |
| 3b | `UPDATE_ENTRY` | `{ id: target.id, patch: { password: candidate.password } }` | `{ entry: VaultEntry }` | **只 patch password**，保持原 siteName/domain/username/notes 不变，避免覆盖用户编辑 |

`requestId` 由 `requestVault` 自动生成，调用方不传。所有调用经 `SavePromptController` 注入的 `request` 函数（内部即 `ContentController.request()` 现有私有封装，捕获异常返回 `null`），因此 `null` 一律按失败/锁定处理。

### 3.4 「保存 vs 更新」判定算法（Q3 精确实现）

```ts
// src/content/save-fields.ts
export function pickUpdateTarget(
  entries: EntrySummary[],
  registrable: string,
  username: string,
): EntrySummary | null {
  const wantedUser = username.trim().toLowerCase();
  const hits = entries.filter((entry) => {
    const stored = registrableDomain(normalizeHost(entry.domain, true));
    return (
      stored === registrable &&
      entry.username.trim().toLowerCase() === wantedUser
    );
  });
  // ISO 8601 UTC 字符串字典序即时间序；updatedAt 最近者胜出
  hits.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return hits[0] ?? null;
}
```

判定真值表：

| 场景 | 规范化可注册域 | 用户名（忽略大小写） | 结果 |
|------|---------------|---------------------|------|
| 陌生站点 | 无匹配 | — | `CREATE_ENTRY` |
| 同域同账号（`www.example.com` vs 存 `example.com`） | 均 `example.com` ✅ | `alice` ≡ `ALICE` ✅ | `UPDATE_ENTRY`（更新最近一条） |
| 同域不同账号 | ✅ | ❌ | `CREATE_ENTRY`（B6：不误更新别的账号） |
| 不同域同账号（`evil-example.com`） | ❌ | ✅ | `CREATE_ENTRY`（防钓鱼，不更新） |
| 多条同域同账号 | ✅ | ✅ | 取 `updatedAt` 最近一条更新，**不新建**、不产生重复 |

> 注意：`MATCH_ENTRIES` 在 background 侧用 `matches(entry.domain, url, mode)` 过滤（v1 行为，零改动）；本函数在内容脚本侧再按可注册域精化，两者叠加即 Q3 语义。

### 3.5 常量与键格式（统一放在 `src/content/save-fields.ts`，不进 core）

| 常量 | 值 | 用途 |
|------|----|------|
| `SAVE_PROMPT_AUTO_DISMISS_MS` | `10_000` | 浮层无操作自动消失（REQ-S04） |
| `LAST_FILLED_TTL_MS` | `5_000` | B5 填充误报抑制窗口（在 index.ts 复用，从 save-fields 导出） |
| `FINGERPRINT_SEPARATOR` | `':'` | 指纹拼接 |
| `IGNORE_KEY_SEPARATOR` | `'::'` | 忽略键拼接 |
| `SITE_NAME_MAX_LENGTH` | `100` | 与 `validateEntryInput` 一致 |
| `MASK_CHAR` | `'•'` | 掩码点 |
| `SAVE_MASK_MAX_RENDER` | 不设上限（CSS `text-overflow: ellipsis`） | 掩码点数量 = 真实长度，视觉截断由 CSS 完成 |

**忽略键格式**：`` `${registrable}::${username.trim().toLowerCase()}` ``，例：`example.com::alice`。内存 `Set<string>`，页面会话级，刷新即空（Q2）。

### 3.6 脱敏预览契约

- 内容脚本 → 浮层：**只有 `maskedLength: number`**。
- `SaveOverlay.render()`：`mask.textContent = MASK_CHAR.repeat(Math.max(0, view.maskedLength))`，使用 `textContent`（不是 `innerHTML`）。
- 断言点（QA）：`shadowRoot.innerHTML` / `document.body.innerHTML` 中**不得出现**提交密码原文；IPC 以外不得有任何字符串包含该密码。
- 掩码长度等于真实密码长度（线框要求），长密码靠 `.pv-save-mask { max-width; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }` 视觉截断。

---

## 4. 调用流程时序图

### 4.1 流程一：登录提交 → 判定新增 → 保存成功

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant FM as 登录表单 DOM
    participant CC as ContentController
    participant SF as save-fields 纯函数
    participant SP as SavePromptController
    participant OV as SaveOverlay (ShadowDOM)
    participant B as requestVault (零改动)
    participant BG as BackgroundController (零改动)
    participant VM as VaultManager + CryptoService (零改动)
    participant ST as storage.local pv.data

    U->>FM: 输入 alice / 新密码 点击登录
    FM->>CC: submit 事件 (document 捕获阶段)
    CC->>CC: event.target → form；若非 idle 则丢弃
    CC->>SF: extractSaveCandidate(form, submitter, {href,title})
    SF->>SF: 单密码框 & 无 new-password/signup/改密特征 & 有非空用户名
    SF-->>CC: SaveCandidate (含 password, registrable=example.com)
    CC->>SP: isRecentFill? ignored.has(key)? 均否
    CC->>CC: hideAllFillOverlays() (B7)
    CC->>SP: handleSubmit(candidate) → state=resolving, flow=++flowId
    SP->>B: VAULT_STATUS
    B->>BG: onMessage
    BG-->>SP: {initialized:true, unlocked:true}
    SP->>B: MATCH_ENTRIES {url: location.href}
    B->>BG: onMessage → handleMatchRequest
    BG-->>SP: {entries: [...]} (已按 domainMatch 过滤)
    SP->>SF: pickUpdateTarget(entries, registrable, username)
    SF-->>SP: null → mode='create'
    SP->>SP: view = {mode:'create', site:'example.com', username:'alice', maskedLength:8}
    SP->>OV: show(view, {onSave,onIgnore,onDismiss})
    OV-->>U: 🔐 是否保存此密码？ 用户:alice 密码:•••••••• [保存][忽略]
    Note over OV,SP: 浮层全程未收到 password 字符串，只收到 maskedLength=8
    U->>OV: 点击[保存]
    OV->>SP: onSave() → state='saving'
    SP->>B: CREATE_ENTRY {entry:{siteName,domain:'www.example.com',username:'alice',password:'…',notes:''}}
    B->>BG: onMessage
    BG->>VM: createEntry(input) → validate → normalizeHost → newId/timestamps
    VM->>VM: AES-256-GCM encrypt(JSON VaultData) 新 IV
    VM->>ST: set pv.data 密文 (仅三键)
    VM-->>BG: VaultEntry (内存明文，不落盘)
    BG-->>SP: {entry}
    SP->>SP: finish(): overlay.dismiss(), candidate=null, state='idle', flowId++
    OV-->>U: 浮层消失（成功不额外打扰；P1 可加轻提示）
```

### 4.2 流程二：同域同用户名 → 更新既有条目

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant FM as 登录表单 DOM
    participant CC as ContentController
    participant SP as SavePromptController
    participant SF as save-fields 纯函数
    participant OV as SaveOverlay (ShadowDOM)
    participant B as requestVault (零改动)
    participant BG as BackgroundController
    participant VM as VaultManager

    U->>FM: 用同账号 alice 提交新密码
    FM->>CC: submit (捕获)
    CC->>SP: handleSubmit(candidate)
    SP->>B: VAULT_STATUS → {unlocked:true}
    SP->>B: MATCH_ENTRIES {url}
    B->>BG: onMessage
    BG->>BG: listSummaries().filter(matches(domainMatch))
    BG-->>SP: entries=[{id:'e1',domain:'example.com',username:'ALICE',updatedAt:'2026-01-01'}, ...]
    SP->>SF: pickUpdateTarget(entries, 'example.com', 'alice')
    SF->>SF: registrable 相等 && username 忽略大小写相等 → 多条按 updatedAt 降序
    SF-->>SP: target = 最近的一条 (id='e1')
    SP->>OV: show({mode:'update', site:'example.com', username:'alice', maskedLength:6, existingSiteName:'Example'})
    OV-->>U: 🔐 更新已保存的密码？ 用户:alice（已有条目） [更新][忽略]
    U->>OV: 点击[更新]
    OV->>SP: onSave()
    SP->>B: UPDATE_ENTRY {id:'e1', patch:{password: newPwd}}
    B->>BG: onMessage
    BG->>VM: updateEntry(id, patch) — 仅替换 password，updatedAt 刷新
    VM->>VM: 重新加密整份 VaultData 并落盘 pv.data
    BG-->>SP: {entry}
    SP->>SP: finish() — 解除所有引用
    Note over SP,VM: 未调用 CREATE_ENTRY，条目总数不变（不产生重复）
```

### 4.3 流程三：忽略 / 未解锁静默跳过 / 注册页跳过

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant FM as 登录表单 DOM
    participant CC as ContentController
    participant SF as save-fields
    participant SP as SavePromptController
    participant OV as SaveOverlay
    participant B as requestVault
    participant BG as BackgroundController

    alt 分支 A：注册页 / 改密页（REQ-S06, B1/B2）
        U->>FM: 提交含 autocomplete=new-password 或两个密码框的表单
        FM->>CC: submit (捕获)
        CC->>SF: extractSaveCandidate(...)
        SF-->>CC: null (命中否定信号)
        CC-->>U: 不弹浮层、不发任何消息（误触发率 0）
    else 分支 B：保险箱未解锁 / 未初始化（Q1, REQ-S05）
        U->>FM: 提交标准登录表单
        FM->>CC: submit → candidate 有效
        CC->>SP: handleSubmit(candidate), flow=N
        SP->>B: VAULT_STATUS
        B->>BG: onMessage
        BG-->>SP: {initialized:true, unlocked:false} 或 {initialized:false}
        SP->>SP: finish(): candidate=null, flowId++ (丢弃明文)
        SP-->>U: 静默，不渲染任何浮层、不引导解锁
    else 分支 C：用户点击[忽略]（Q2, REQ-S04）
        U->>FM: 提交标准登录表单 → 浮层出现
        U->>OV: 点击[忽略]
        OV->>SP: onIgnore()
        SP->>SP: ignored.add('example.com::alice') 仅内存 Set
        SP->>SP: finish(): 明文解除引用, state='idle'
        U->>FM: 同页面会话再次提交同账号
        FM->>CC: submit
        CC->>SP: ignored.has(key) 为 true
        CC-->>U: 不再弹浮层、不发消息（刷新页面后 Set 重建，恢复提示）
    else 分支 D：超时 / 外部点击 / 导航（REQ-S04, B9）
        OV->>OV: 10s 无操作或 document pointerdown 在宿主之外或 window pagehide
        OV->>SP: onDismiss()
        SP->>SP: finish() — 不保存、清空引用；pagehide 另清 lastFilled
    end
```

### 4.4 补充：插件自身填充的误报抑制与浮层互斥（B5/B7）

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant CC as ContentController
    participant FO as FillOverlay (既有)
    participant SO as SaveOverlay
    participant SP as SavePromptController
    participant FM as 表单 DOM

    U->>FO: 点击🔐选择候选条目
    FO->>CC: onPick(entry) → GET_ENTRY → fill()
    CC->>FM: 原生 setter + input/change (不派发 submit)
    CC->>CC: lastFilled = {domain,username,fingerprint,at:now} + 5s 定时器
    CC->>SO: savePrompt.dismiss() (互斥：关保存浮层)
    U->>FM: 点击登录 → 真实 submit
    FM->>CC: submit (捕获)
    CC->>CC: matchesRecentFill(lastFilled, candidate, now) === true (≤5s, 指纹一致)
    CC->>CC: 清除 lastFilled + 定时器，return（不弹保存浮层）
    Note over CC,FM: 若用户手动改了密码再提交，指纹不一致 → 正常进入保存流程
```

---

## 5. 边界与安全落点（逐条对应 PRD）

### 5.1 REQ-S01 ~ S08 落地映射

| 需求 | 代码落点 | 具体实现 | 验收断言 |
|------|----------|----------|----------|
| **REQ-S01** submit 检测与字段提取 | `index.ts` `start()` + `handleSubmit()`；`save-fields.ts` `extractSaveCandidate()` | document 捕获阶段监听；form 作用域内取唯一可见密码框 + 用户名框（`autocomplete`/name/id 启发式）；两者缺一或密码为空即 null；明文只进局部变量 | 标准登录表单点登录后候选提取成功；空密码/无用户名框不进流程 |
| **REQ-S02** 保存浮层 | `overlay.ts` `SaveOverlay` + `styles.ts` `SAVE_PROMPT_CSS` | Shadow DOM 隔离；复用 `.pv-panel` 视觉；锚定密码框 `rect` 定位不遮挡；字段=站点/用户名/掩码/按钮；文案按 mode 切换；全局单例 | 宿主页 CSS 不影响浮层；同一时刻 DOM 中只有一个 `[data-pv-overlay]` 保存面板 |
| **REQ-S03** 更新而非新增 | `save-prompt.ts` `resolve()` + `save-fields.ts` `pickUpdateTarget()` | VAULT_STATUS → MATCH_ENTRIES → Q3 判定 → CREATE/UPDATE_ENTRY；字段填法见 3.3 | 同域同用户名只更新既有条目，条目数不变；大小写差异仍命中 |
| **REQ-S04** 忽略去重/节流 | `ignored: Set<string>` + 状态机 + `SaveOverlay` 定时器/外部点击 + `pagehide` | 忽略键 `registrable::lower(username)` 仅内存；`state!=='idle'` 丢弃重复 submit；10s/外部点击/导航自动消失 | 忽略后本次会话同键不再提示；刷新后恢复；连点只弹一次 |
| **REQ-S05** 未解锁静默跳过 | `save-prompt.ts` `resolve()` 首段 | `!status?.unlocked \|\| !status?.initialized` → `finish()`，不渲染、不提示 | 锁定态提交后 DOM 无浮层、无新增消息 |
| **REQ-S06** 仅真正登录表单 | `save-fields.ts` `shouldSkipForm()` | ≥2 密码框 / `new-password` / signup 特征 / 改密特征 / 无用户名框 → null | 注册页、改密页、纯搜索框零弹窗 |
| **REQ-S07** 安全 | 全链路 + 3.6 契约 | 明文只在内存与 IPC；浮层只见长度；`finish()` 同步解除引用；无 fetch/XHR；manifest 零改动 | grep 无 fetch/XHR/明文写 DOM/日志；抓包零请求；`pv.data` 解密后才有明文 |
| **REQ-S08** 多浏览器兼容 | 全量标准 Web API | Shadow DOM；IIFE 内容脚本；复用 `<all_urls>`；不新增权限/宿主权限 | Chrome MV3 与 Firefox 构建产物行为一致 |
| **P1 S09-S14** | **本次不实现** | 轻提示/SPA 回退/savePromptEnabled/强度提示/注册联动/多账号选择均不在本次增量；不改 Settings 类型、不新增消息 | 不影响 P0 验收；不引入任何额外存储键 |

### 5.2 B1 ~ B9 落地映射

| 边界 | 触发条件 | 代码落点 / 机制 |
|------|----------|-----------------|
| **B1** 注册页 new-password / 双密码框 | `autocomplete` 分词含 `new-password`；可见 `type=password` 数量 ≥2 | `shouldSkipForm()` 前两条否定信号 → `extractSaveCandidate()` 返回 null |
| **B2** 改密页 | `action`/`id`/`name`/`submitter` 含 `change-password`/`reset-password`/`update-password`/`forgot`/`recover`；或新旧双密码框 | `shouldSkipForm()` 正则信号 + 密码框计数 |
| **B3** 同页多表单 | 多个 `<form>` 同屏 | 只处理 `event.target` 的 form；`extractSaveCandidate(form,...)` 全程 `form.querySelectorAll`；状态机保证同时只有一个 SaveOverlay |
| **B4** SPA 无 form | P0 仅真实 `submit` 事件 | 捕获阶段监听 document；P1 的 MutationObserver/按钮 click 回退不在本次范围 |
| **B5** 插件填充误报 | 填充后 5s 内提交同账号同密码 | `fill()` 写 `LastFilledRecord`（指纹）；`matchesRecentFill()` 命中则抑制；现有 `setNativeValue` 只派发 `input/change` 不派发 `submit`（已满足，零改动）；导航时清记录 |
| **B6** 多同域账号 | 同域存在 alice/bob 两条 | `pickUpdateTarget()` 用「可注册域 + 用户名忽略大小写」精确定位；无匹配走 CREATE |
| **B7** 与填充浮层互斥 | submit 时填充 panel 开着；或保存 panel 开着时点🔐 | submit → `hideAllFillOverlays()`（只 `hide()` 不 `destroy()`）；`injectTrigger()`/`openOverlay()` 首行 `savePrompt.dismiss()` |
| **B8** 站点名 | 中文/超长 title | `buildSiteName()`：`\s+` 折叠、trim、非空优先、`.slice(0,100)`；浮层展示用 `registrable` 而非 title，与线框一致 |
| **B9** 提交即跳转 | 提交后页面导航，用户未确认 | 未确认不会自动保存（本设计只在点[保存]时发写消息）；异步结果用 `flowId` 校验丢弃；`pagehide` 调 `dismiss()` + 清 `lastFilled`；不 `preventDefault()`、不阻塞登录 |

### 5.3 安全红线验证清单

| 红线 | 保证机制 | QA 检查方式 |
|------|----------|-------------|
| 明文不落盘 | 只有 background 的 `VaultManager` 调 `persist()`，写入前 `encrypt()`；内容脚本无任何 `storageSet` | 提交+保存后读取 `pv.data`，断言不含密码子串；解密后才可见 |
| 明文不联网 | 无 `fetch`/`XHR`/`sendBeacon`；消息是扩展内部 IPC | 源码 grep；DevTools Network 面板零请求 |
| 明文不进 DOM/ShadowRoot | `SavePromptView` 只有 `maskedLength`；所有文本用 `textContent` | `document.body.innerHTML` 与 `shadowRoot.innerHTML` 均不含密码 |
| 明文不进日志 | 新模块不 import logger；不 `console.*` | grep 新模块无 `console`/`logger` |
| 终态 <1s 解除引用 | `finish()` 同步执行，所有终态均调用 | 单测：`onSave`/`onIgnore`/`onDismiss` 后 `(controller as any).candidate === null` |
| 三键存储不变 | 忽略键在 Set，不写 storage | `pv.settings` 无新字段；storage keys 恰为三个 |
| 权限不变 | manifest 零改动 | 两版 manifest diff 为空；无 `host_permissions` |
| 加密不变 | 不触碰 `crypto.ts`/`vault.ts` | `KDF.ITERATIONS===600000`；payload `{v:1,alg:'AES-256-GCM'}` |

---

## 6. 待明确事项与设计假设

**阻塞编码的问题：无。** 主理人已拍板 Q1（未解锁静默跳过）、Q2（忽略仅页面会话）、Q3（可注册域 + 用户名忽略大小写 + updatedAt 最近），本文按此实现。

以下为**非阻塞的既定假设**，工程师按此实现，无需再确认：

| # | 假设 | 依据 / 影响 |
|---|------|-------------|
| A1 | 站点名取清洗后的 `document.title`，为空时回退可注册域，截断 100 | B8 允许二选一；QA 断言按此规则。若 PM 想固定显示域名，只需改 `buildSiteName()` 一行 |
| A2 | B5 抑制记录存密码指纹而非原文 | 语义等价、更安全；不新增依赖或存储。工程师**不得**改回存明文 |
| A3 | JS 字符串无法物理归零，「内存清零」按解除引用实现，驻留 <1s | 浏览器语言限制；已通过 `finish()` 同步执行保证 |
| A4 | P1 项（S09–S14）本次完全不实现，Settings 类型不变 | 主理人增量范围是 P0；`savePromptEnabled` 若提前做会触碰 core/types + background，违反最小改动 |
| A5 | 否定信号采用保守正则，不含 `login/signin` 等宽泛词 | 避免误杀正常登录页；对极端自定义表单（如用 text 框伪装新密码字段）P0 不覆盖，属 P1 增强 |
| A6 | `SaveOverlay` 的外部点击监听用 `pointerdown` 且延迟一个宏任务挂载 | 避免触发 submit 的那次点击立刻关闭刚弹出的浮层；Shadow DOM 事件在 document 层 retarget 到 host，`host.contains(target)` 判定有效 |
| A7 | 用户点[保存]后同帧立即导航，写消息由 background 继续处理 | `finish()` 在拿到响应后执行；若内容脚本被销毁，消息可能中断，属浏览器固有限制；B9 只约束「未确认不保存」 |

---

# Part B：增量任务分解

## 7. 依赖包列表

**新增依赖：无。** 完全复用 v1 既有依赖（Vite 5 / React 18 / MUI 5 / TS 5 / tldts 6 / Vitest 2 / jsdom 24）。新模块只 import `@/core/domain`（`normalizeHost`/`registrableDomain`）与 `@/core/types`（类型），以及原生 DOM API。

## 8. 增量任务列表（按依赖顺序，共 4 项）

> 本增量为存量项目迭代：manifest / 构建配置 / 依赖声明均已就绪且**零改动**。T01 承担「增量基础设施」职责：建立两个新的内容脚本模块骨架、内部常量契约与 jsdom 测试基座，为后续任务提供稳定接口。

### T01 — 增量基础设施：纯逻辑层与测试基座

| 项 | 内容 |
|----|------|
| **任务 ID** | T01 |
| **任务名** | 建立 `save-fields.ts` 纯逻辑层（类型/常量/提取/跳过/匹配/键/掩码/指纹）与单测基座 |
| **优先级** | P0 |
| **依赖** | 无 |
| **涉及文件** | `src/content/save-fields.ts`（新增）、`tests/save-fields.test.ts`（新增）、`tests/save-prompt.test.ts`（新增，先建 describe 骨架与 mock 工具） |
| **实现要点** | ① 按 3.2 定义 `SaveCandidate`/`SavePromptView`/`LastFilledRecord`；② 按 3.5 定义全部常量；③ 实现 `isVisibleLike`/`isTextualInputLike`/`shouldSkipForm`/`extractSaveCandidate`（严格 form 作用域 + 1.3 全部否定信号 + `href/title` 注入）；④ 实现 `buildIgnoreKey`/`pickUpdateTarget`（Q3 精确算法）/`buildSiteName`/`maskPassword`/`fingerprintPassword`（FNV-1a）/`matchesRecentFill`；⑤ 纯函数不读全局（除显式传入的默认值），便于 jsdom 断言 |
| **验收要点** | `npm test -- save-fields` 全绿；用例至少覆盖：`new-password`/双密码框/signup 特征跳过；无用户名框跳过；`evil-example.com` 不匹配；`ALICE`≡`alice`；多条同用户名取 `updatedAt` 最近；`buildSiteName` 超长截断 100；`maskPassword(8)==='••••••••'`；指纹匹配/不匹配。函数内无 `chrome.*`/`fetch`/`console` |

### T02 — Shadow DOM 保存浮层与样式

| 项 | 内容 |
|----|------|
| **任务 ID** | T02 |
| **任务名** | 新增 `SaveOverlay`（复用填充浮层视觉）与 `SAVE_PROMPT_CSS` |
| **优先级** | P0 |
| **依赖** | T01（依赖 `SavePromptView` 类型与 `maskPassword`/`SAVE_PROMPT_AUTO_DISMISS_MS`） |
| **涉及文件** | `src/content/overlay.ts`（修改：末尾新增 `SaveOverlay`，`FillOverlay` 零改动）、`src/content/styles.ts`（修改：末尾追加 `SAVE_PROMPT_CSS`）、`tests/save-overlay.test.ts`（新增） |
| **实现要点** | ① host tag `pv-save-overlay` + `data-pv-overlay="true"`；`attachShadow({mode:'open'})`；`style.textContent = OVERLAY_CSS + SAVE_PROMPT_CSS`；② `show(view, handlers)` 按 `mode` 切换标题/按钮文案，字段全用 `textContent`；掩码用 `maskPassword(view.maskedLength)`；③ 定位算法与 `FillOverlay.updatePosition()` 一致（panel 锚在密码框下方，越界时翻到上方）；④ 10s `setTimeout` + 延迟挂载的 `document pointerdown` 外部点击 + `dismiss()`；所有关闭路径调用 `handlers.onDismiss()`；⑤ [保存]/[忽略] 按钮 `stopPropagation()` 并回调；⑥ 面板绝不接收 password 字符串 |
| **验收要点** | jsdom 中 show 后 `shadowRoot.textContent` 含掩码点且不含真实密码；`update` 模式显示「更新已保存的密码？」；10s 后宿主节点被移除；外部点击关闭；点击宿主内部不关闭；宿主页面样式无法穿透（Shadow DOM 边界存在） |

### T03 — 流程编排与 ContentController 集成

| 项 | 内容 |
|----|------|
| **任务 ID** | T03 |
| **任务名** | `SavePromptController` 状态机 + 内容脚本捕获 submit 接入 + 互斥与抑制 |
| **优先级** | P0 |
| **依赖** | T01, T02 |
| **涉及文件** | `src/content/save-prompt.ts`（新增）、`src/content/index.ts`（修改，按 2.4 行级落点）、`tests/save-integration.test.ts`（新增，jsdom + mock BrowserAPI 端到端） |
| **实现要点** | ① `SavePromptController` 按 1.4 状态机实现 `handleSubmit`/`dismiss`/`resolve`/`confirm`/`ignore`/`finish`，注入 `request`/`createOverlay`；② `flowId` 守卫所有异步返回；③ `ignored` Set 与 `state` 门控；④ `index.ts` 注册捕获 submit + `pagehide`，`fill()` 写 `lastFilled` 指纹 + 5s 定时器，填充/保存浮层双向互斥；⑤ 端到端测试：构造 form → dispatch `submit` → mock 消息到 `VaultManager` → 断言 `pv.data` 为 AES-GCM 密文、无明文、条目数变化符合新增/更新 |
| **验收要点** | 流程一/二/三（第 4 节）在测试中复现；未解锁零浮层零写消息；忽略后同会话不再提示；`state!=='idle'` 时重复 submit 被丢弃；`pagehide` 后迟到响应不渲染；集成测试全绿；`npm run build:chrome` 与 `build:firefox` 均成功，产物 manifest 与 v1 diff 为空 |

### T04 — 边界与安全回归（自测）

| 项 | 内容 |
|----|------|
| **任务 ID** | T04 |
| **任务名** | B1–B9 场景回归、明文泄漏检查、双浏览器产物核对 |
| **优先级** | P1（随本次交付完成） |
| **依赖** | T03 |
| **涉及文件** | `tests/save-fields.test.ts`（追加 B1/B2/B3/B6/B8 用例）、`tests/save-prompt.test.ts`（追加 B5/B7/B9 用例）、`tests/save-integration.test.ts`（追加安全断言语料） |
| **实现要点** | ① 逐条按 5.2 表构造场景；② 断言 `document.body.innerHTML`/`shadowRoot.innerHTML` 不含密码；③ 断言终态后 `(controller as any).candidate === null`；④ 断言 storage keys 仍为 `pv.meta`/`pv.data`/`pv.settings` 三个；⑤ grep 新模块无 `fetch`/`XHR`/`console`/`chrome.*`；⑥ 两浏览器构建产物比对 manifest 无权限新增 |
| **验收要点** | `npm test` 全量绿；`npm run lint` 无新增告警；QA 可按第 9 节清单直接复测；M1/M2/M3 指标全部满足 |

## 9. 共享知识（跨文件约定）

| 类别 | 约定 |
|------|------|
| **命名** | 新文件 `kebab-case.ts`；类型 `PascalCase`；函数/变量 `camelCase`；常量 `UPPER_SNAKE_CASE`；消息 type 不新增 |
| **模块边界** | `save-fields.ts` = **纯函数**（无副作用、无浏览器 API、无消息）；`save-prompt.ts` = **编排**（唯一持有明文状态与发消息的对象）；`overlay.ts` = **渲染**（只见 view，不见明文）。三层不得互相越界 |
| **去重键** | `registrable::lowercase(trim(username))`，分隔符 `::`；只在 `SavePromptController.ignored`（内存 Set）中，不持久化 |
| **密码指纹** | `` `${password.length}:${fnv1a(password).toString(16)}` ``；FNV-1a 32 位实现放 `save-fields.ts`，非加密用途，仅用于 B5 相等判定 |
| **时间阈值** | 浮层自动消失 10s（`SAVE_PROMPT_AUTO_DISMISS_MS`）；填充抑制 5s（`LAST_FILLED_TTL_MS`）；`at` 用 `Date.now()`（毫秒） |
| **时间格式** | `updatedAt` 等仍是 ISO 8601 UTC 字符串；比较用字典序（等价时间序） |
| **消息** | 只走既有四条 type；请求/响应信封 `{type,payload?,requestId}` / `{ok,data?,errorCode?}` 不变；`request` 返回 `null` 视为失败并 `finish()` |
| **浮层** | 一个页面同时最多一个保存面板；新面板出现前先关旧的；`data-pv-overlay="true"` 保持（现有 MutationObserver 忽略自身节点的机制依赖它，零改动） |
| **DOM 写入** | 一律 `textContent`；禁止 `innerHTML`/`insertAdjacentHTML` 写入任何用户数据 |
| **安全** | 不 `preventDefault()` submit（不阻塞登录）；不新增权限；不改 manifest；不写日志；不新增 storage key |
| **内存** | 终态统一走 `finish()`：`overlay.dismiss()` → `candidate=null` → `updateTarget=null` → `state='idle'` → `flowId++` |

### QA 测试要点（交付给 QA 的用例清单）

| 组 | 用例 | 预期 |
|----|------|------|
| 字段提取 | 标准登录表单（username + 单 password）提交 | 弹「是否保存此密码？」 |
| 字段提取 | 邮箱型 `autocomplete=email` 用户名框 | 正确提取并展示 |
| 跳过 B1 | `autocomplete=new-password`（含多余 token） | 零弹窗、零消息 |
| 跳过 B1 | 两个密码框（注册确认密码） | 零弹窗 |
| 跳过 B2 | `action=/change-password` + 新旧密码框 | 零弹窗 |
| 跳过 B4 | 纯搜索框（无密码框） | 零弹窗 |
| 跳过 B6 | 只有密码框无用户名框 | 零弹窗 |
| 未解锁 Q1 | 锁定 / 未初始化状态提交 | 静默，无浮层、无写消息、明文已丢弃 |
| 新增 | 陌生域提交 → [保存] | `pv.data` 新增一条，`domain`/`username`/`notes:''` 正确 |
| 更新 Q3 | `www.example.com` 提交同账号 alice（库中为 `example.com`/`ALICE`） | 弹「更新」，[更新]后条目数不变、密码更新 |
| 更新 Q3 | 库中同域有 alice 两条不同 `updatedAt` | 只更新最近那条 |
| 多账号 B6 | 库中同域 alice + bob，提交 alice | 只更新 alice，不新建 bob 副本 |
| 去重 | 浮层显示时连续点击登录 / 重复 dispatch submit | 只弹一次 |
| 忽略 Q2 | 点[忽略]后同页同账号再提交 | 不再提示；刷新页面后恢复提示；storage 无新增键 |
| 消失 | 10s 无操作 / 点击浮层外 / 页面导航 | 浮层消失且不保存；导航后迟到响应不弹窗 |
| 误报 B5 | 用🔐填充后 5s 内点登录 | 不弹保存提示；改掉密码再提交则正常提示 |
| 互斥 B7 | 填充 panel 打开时提交 / 保存浮层打开时点🔐 | 任一时刻只有一个浮层面板可见 |
| 脱敏 | 检查 `body.innerHTML` 与 `shadowRoot.innerHTML` | 掩码点数量 = 真实密码长度，且无明文子串 |
| 落盘 | 读取 `pv.data` | 只有 AES-GCM 密文（`v:1`/`alg`/`iv`/`authTag`/`ct`），无明文；解密后可见 |
| 网络 | DevTools Network + 源码 grep | 零请求、无 `fetch`/`XHR`/`sendBeacon` |
| 兼容 | `build:chrome` 与 `build:firefox` 产物加载 | P0 行为一致；manifest 无 `host_permissions`；仍三存储键 |

## 10. 任务依赖图

```mermaid
graph LR
    T01["T01 增量基础设施<br/>save-fields 纯逻辑 + 测试基座"]
    T02["T02 保存浮层<br/>SaveOverlay + SAVE_PROMPT_CSS"]
    T03["T03 编排与集成<br/>SavePromptController + ContentController"]
    T04["T04 边界安全回归<br/>B1-B9 / 明文泄漏 / 双浏览器"]

    T01 --> T02
    T01 --> T03
    T02 --> T03
    T03 --> T04

    style T01 fill:#e3f2fd,stroke:#1565c0
    style T02 fill:#fce4ec,stroke:#c2185b
    style T03 fill:#fff4e6,stroke:#e65100
    style T04 fill:#e8f5e9,stroke:#2e7d32
```

> 并行提示：T01 一旦导出 `SavePromptView` / `SaveCandidate` 接口契约，T02 即可与 T03 的控制器骨架并行开发；T03 需在 T02 提供 `SaveOverlay` 后完成 wired 集成。
