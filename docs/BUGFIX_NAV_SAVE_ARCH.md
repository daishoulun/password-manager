# BugFix 增量系统设计 — 「跳转后继续提示」保存凭据修复

| 项目 | 内容 |
|------|------|
| 文档类型 | BugFix 增量架构设计（唯一技术依据）+ 增量任务分解 |
| 项目 | `local_password_vault_extension` v1.1 → v1.1.1 |
| 输入 | 主理人齐活林经 BugFix SOP 分派；已拍板方向「跳转后继续提示」；`docs/INCREMENT_ARCH_SAVE_PROMPT.md` 及当前实际源码（2026-12-11 全量读取） |
| 作者 | 高见远（Gao）· 架构师 |
| 下游 | 工程师按第 9 节任务编码；QA 按第 10 节用例验证 |
| 交付物 | 本文（含 4 条时序图 + 1 类图）；**不覆盖** `docs/sequence-diagram.mermaid` / `docs/class-diagram.mermaid`（那是 v1.0 产物，覆盖属破坏性变更，故增量图内嵌本文） |

> 行号基于当前源码，仅用于定位；实现以**函数名 + 字段名**为准。所有新增契约（type/常量/字段）在第 10.1 节集中列出。

---

# Part A：增量系统设计

## 1. 根因与方案概述

### 1.1 根因（为什么旧方案在整页跳转下必失败）

v1.1 的保存链路完整发生在**页面(content script)生命周期内**：

```
submit(捕获) → extractSaveCandidate → VAULT_STATUS → MATCH_ENTRIES
  → pickUpdateTarget → SaveOverlay.show → [用户点保存] → CREATE_ENTRY/UPDATE_ENTRY
```

三个致命耦合点：

| # | 耦合 | 后果 |
|---|------|------|
| R1 | 浮层 DOM 挂在 `document.body`（`SaveOverlay` L171），是页面 DOM 的一部分 | 表单默认提交触发整页导航，旧 `Document` 连同整个 content script 世界被销毁，浮层随之消失 |
| R2 | 明文凭据只存在 `SavePromptController.candidate`（content 内存，L34） | 页面销毁即丢失明文；无法在"新页面"重建待保存意图 |
| R3 | 判定与写入都在 content 侧发起（`resolve` / `confirm`） | 要求用户在"页面仍存活"的窗口内完成点击；而登录成功后的跳转是**毫秒级**的，窗口几乎为零 |

结论：在"不阻塞登录"（不 `preventDefault()`）的硬约束下，只要"待确认状态"留在页面里，就必然随页面销毁而丢失。**必须把状态移到跨页面存活的 background。**

### 1.2 新方案（如何在不阻塞登录的前提下解耦）

核心思想：**submit 瞬间把"待确认意图"以密文形式搬到 background 内存；提示与确认在新页面重生。**

```
submit(捕获, 不 preventDefault)
  ├─ content 保留既有判定：VAULT_STATUS / MATCH_ENTRIES / pickUpdateTarget  →  mode/view
  └─ STAGE_PENDING（唯一一次含明文的扩展内 IPC）
        → background：AES-GCM(sessionKey) 加密密码 → 存入内存 Map（跨页面存活）
        → 页面正常跳转（content 世界销毁，无所谓）
新页面 content.start()
  └─ QUERY_PENDING（带 tabId 由 sender 注入 + url）
        → background：tabId + 可注册域 + 状态 + TTL 四重校验 → 返回脱敏 view
        → 新页面弹 SaveOverlay（用户有充足时间操作）
  └─ DECIDE_PENDING { pendingId, decision }
        → background：解密 → createEntry/updateEntry → 删除 pending（幂等）
```

不变量：**不调用 `preventDefault()`、不改登录行为、明文只跨一次扩展内 IPC、密文只在 background 内存、写入路径明文不出 background。**

### 1.3 分工决策（方案 X：判定留 content，暂存/写入在 background）

- **保留 content 侧判定**：`VAULT_STATUS`→`MATCH_ENTRIES`→`pickUpdateTarget` 原样复用 → Q1(未解锁静默)、Q3(更新判定)、B5(填充抑制)、REQ-S06(注册页跳过) **零改动、既有测试零改语义**。
- **background 只新增三件事**：加密暂存（STAGE）、查询消费（QUERY）、解密写入（DECIDE）。
- 明文写入路径从 v1.1 的「content 发明文给 CREATE_ENTRY」收敛为「DECIDE 只传 pendingId，明文不出 background」——安全性反而提升。

### 1.4 明确选择：当前页是否也弹？（选 B）

> 任务要求的第 5 点：明确选择 + 去重方案。

**选择 B：统一为「先暂存，再由当前页与新页共同消费同一个 pending」。**

| 维度 | A（当前页直弹 + 暂存兜底） | **B（本设计采用）** |
|------|---------------------------|---------------------|
| 写路径 | 两条（当前页 CREATE/UPDATE + 暂存 DECIDE） | **一条（只有 DECIDE）** |
| 重复保存风险 | 高，需跨两条路径去重 | **低，pending 删除即幂等** |
| 去重状态 | 分散（candidate + pending） | **集中在 pending 状态机** |
| 代码改动 | 保留两套写逻辑 | 只改 `confirm`→`decide` 一处 |

B 的具体行为：
- submit → STAGE 成功 → **当前页立即弹浮层（快速路径，体验与 v1.1 相同）**；handlers 统一改成 `decide(pendingId, decision)`。
- 用户没点就跳转 → 当前页浮层随 DOM 销毁 → 新页 QUERY → 若 pending 仍为 `pending` → **再弹（兜底，符合预期）**。
- 用户在当前页已确认 → DECIDE 删除 pending → 新页 QUERY 返回 null → **不重复提示**。
- "只提示一次"的精确定义：**任一时刻最多一个浮层为同一 pending 服务**；由 `SavePromptController` 单例状态机 + background pending 终态删除共同保证。当前页未确认就跳转导致的"当前页一次 + 新页一次"不是重复，而是**恢复中断的交互**，正是本 Bug 的修复目标。

---

## 2. 暂存数据结构与生命周期

### 2.1 PendingSave 类型（background 内存，密文存储）

存放于新建 `src/background/pending-store.ts` 的 `Map<string, PendingSave>`。类型定义放 `src/core/types.ts`（供消息映射引用）。

| 字段 | 类型 | 说明 |
|------|------|------|
| `pendingId` | `string` | `crypto.randomUUID()`，全局唯一，DECIDE 的句柄 |
| `tabId` | `number` | **来自 `sender.tab?.id`**，非 content 自报；一级隔离维度 |
| `domain` | `string` | `normalizeHost(url, true)`，写入时作 `EntryInput.domain` |
| `registrable` | `string` | 可注册域，QUERY 域匹配的唯一键（防钓鱼） |
| `siteName` | `string` | ≤100，写入时作 `EntryInput.siteName` |
| `username` | `string` | trim 后，写入用 + 展示用 |
| `sealedPassword` | `EncryptedPayload` | **AES-GCM 密文**（`{v,alg,iv,authTag,ct}`），绝不存明文 |
| `maskedLength` | `number` | = 原密码长度，浮层只显示该数字派生的掩码点 |
| `mode` | `'create' \| 'update'` | STAGE 时由 content 的 Q3 判定结果带入 |
| `updateTargetId` | `string?` | update 模式的目标 entry id |
| `existingSiteName` | `string?` | update 模式展示「已有条目」用 |
| `createdAt` | `number` | `Date.now()`，TTL 基准 |
| `status` | `'pending' \| 'confirmed' \| 'ignored'` | 状态机；QUERY 只认 `pending` |

### 2.2 密文暂存细节与安全红线

- 加密：`VaultManager.sealForPending(plain)` → 内部 `encrypt(plain, this.requireKey())`，用**当前 sessionKey**（PBKDF2 派生的 AES-256-GCM key，不可导出），**每次新 IV**（`crypto.ts` L135 `randomBytes(12)`），tag 128bit。载荷与落盘格式同构但**不写 storage**。
- 解密：`VaultManager.unsealForPending(payload)` → `decrypt(payload, this.requireKey())`。
- 为什么满足红线：
  - **不落盘**：`PendingStore` 只操作内存 `Map`，从不调用 `BrowserAPI.storageSet`。storage keys 仍恰为 `pv.meta`/`pv.data`/`pv.settings`。
  - **不写日志**：`pending-store.ts` / 新 background case 不 import logger、不 `console.*`（现有 background 无日志，保持）。
  - **不进 DOM**：QUERY 返回的 `PendingSaveView` 只含 `maskedLength`，无密码、无密文；浮层沿用 `maskPassword()`。
  - **明文驻留最短**：STAGE handler 内 `const pwd = body.password; pending.sealedPassword = await sealForPending(pwd); pwd = ''`（解除引用）；DECIDE handler 解密后直传 `createEntry/updateEntry`，函数返回即解除引用。
  - **不联网**：全为扩展内 IPC（`runtime.sendMessage`），无 `fetch/XHR/sendBeacon`；manifest 零改动。

### 2.3 存哪里 + SW 回收 fail-safe 取舍

- **存 background 内存 Map，不存 `chrome.storage`**。理由：暂存是短时会话态，落盘会引入"密文持久化 + 密钥轮换后不可解 + 泄漏面扩大"三重问题。
- **Chrome MV3 Service Worker 被回收 → Map 丢失 = fail-safe**：用户最多丢失一次保存提示（本 Bug 的良性退化），但**明文与密文一起消失，绝不泄露**；不会错误写入、不会跨会话残留。
- **Firefox background 为持久脚本**（manifest `background.scripts`），Map 不因回收丢失，但仍受 TTL / 锁定 / DECIDE 清理约束，行为一致。
- 结论：该取舍**可接受**——安全性优先于"提示必达"，且正常场景（TTL 5 分钟内）SW 保持存活，任何消息都会唤醒它。

### 2.4 TTL 与清理时机

- `PENDING_TTL_MS = 300_000`（5 分钟，放 `core/constants.ts`）。
- 清理触发：

| 时机 | 动作 | 落点 |
|------|------|------|
| STAGE / QUERY / DECIDE 入口 | `store.sweepExpired(now)` 惰性清理 `now - createdAt > TTL` 的项 | `pending-store.ts` |
| DECIDE save/update/ignore 成功或失败 | 置对应终态并从活跃索引移除（保留终态项到 TTL 过期，保证幂等返回 `NOT_FOUND`） | `route` DECIDE case |
| tab 关闭 | `store.removeByTab(tabId)` | `background/index.ts` 注册 `BrowserAPI.tabsOnRemoved` |
| 锁定 / 超时 | `store.clearAll()`（密钥已失效） | `handleAlarm()`、`LOCK` case |
| 改主密码 / 导入备份 | `store.clearAll()`（密钥轮换，旧密文不可解） | `CHANGE_MASTER_PASSWORD` / `IMPORT_BACKUP` case |

### 2.5 tabId 关联（防串号）

- **来源**：`BrowserAPI.onMessage` 已把 `sender` 传给 handler（`browser.ts` L205-206），但 `startBackground()` L162 当前丢弃了它。改造：`onMessage((message, sender) => controller.onMessage(message, sender))`；`BackgroundController.onMessage(message, sender?: { tab?: { id?: number } })` → route 内提取 `const tabId = (sender as ...)?.tab?.id`，无效则对暂存类消息返回 `VALIDATION_ERROR`。
- content **不传 tabId**（它无法可靠知道自己的 tabId）；全部由 background 从 `sender` 注入，攻击者无法伪造。
- 隔离：`PendingStore.query(tabId, url, now)` 与 `consume(pendingId, tabId)` 都强制 `p.tabId === tabId`，跨 tab / 跨窗口一律不命中。

---

## 3. 新增 / 变更消息协议（只新增 3 条 type）

### 3.1 总表

| type | 方向 | payload | data | errorCode |
|------|------|---------|------|-----------|
| `STAGE_PENDING` | content→bg | `{ url, domain, registrable, siteName, username, password, maskedLength, mode, updateTargetId?, existingSiteName? }`（**password 明文，全项目唯一一次含明文 IPC**） | `StageResult` = `{ status:'staged', pendingId, view }` \| `{ status:'skipped', reason:'locked'\|'invalid' }` | `VALIDATION_ERROR`, `LOCKED` |
| `QUERY_PENDING` | content→bg | `{ url }` | `{ pending: PendingSaveView \| null }`（未解锁/无匹配均返回 `null`） | `VALIDATION_ERROR`（tabId 缺失时） |
| `DECIDE_PENDING` | content→bg | `{ pendingId, decision:'save'\|'update'\|'ignore' }` | `{ ok: true }` | `NOT_FOUND`, `LOCKED`, `VALIDATION_ERROR`, `STORAGE_ERROR` |

- `requestId` 仍由 `requestVault` 自动生成；信封 `{type,payload?,requestId}` / 响应 `{ok,data?,errorCode?}` **不变**。
- `isVaultMessage()` 的 `VALID_TYPES` 源自 `MESSAGE_TYPES`（`messages.ts` L63），新增 type 加到 `MESSAGE_TYPES` 即自动通过校验，无需改该函数。
- `MessagePayloadMap` / `MessageDataMap`（`messages.ts` L27-61）各加 3 条映射；`PendingSaveView`/`StageResult` 从 `core/types.ts` import。

### 3.2 STAGE_PENDING（提交瞬间）

```
payload.password 只在此消息出现；background 收到后立即加密，明文局部引用随即清空。
background 流程：
  1) sweepExpired(now)
  2) tabId 校验；vault.isUnlocked() 否 → data={status:'skipped',reason:'locked'}
  3) payload 基本校验（domain/registrable/username/password 非空）→ 否则 VALIDATION_ERROR
  4) 去重：若已有同 (tabId, registrable, username) 且 status==='pending' 且未过期 → 复用其 pendingId/view，不新建
  5) sealedPassword = await vault.sealForPending(password)
  6) store.set(pending) → data={status:'staged', pendingId, view}
```

### 3.3 QUERY_PENDING（新页面启动）

```
background 流程：
  1) sweepExpired(now)；tabId 校验
  2) !vault.isUnlocked() → { pending:null }
  3) 遍历该 tabId 的 pending，取 status==='pending' 且 canConsume(p) 的最近一条：
       canConsume(p) = (registrableDomain(normalizeHost(url,true)) === p.registrable)
     → 命中返回脱敏 view；无命中 null
  4) 绝不在 data 中携带 sealedPassword / password / 任何密文字段
```

### 3.4 DECIDE_PENDING（确认保存 / 忽略）

```
background 流程：
  1) sweepExpired；tabId 校验
  2) p = store.get(pendingId)；!p 或 p.tabId!==tabId 或 p.status!=='pending' 或过期 → NOT_FOUND（幂等）
  3) decision==='ignore' → p.status='ignored' → {ok:true}
  4) 否则：!isUnlocked() → LOCKED（保留 pending 供解锁后重试）
       plain = await vault.unsealForPending(p.sealedPassword)
       mode==='update' && p.updateTargetId ? vault.updateEntry(id,{password:plain})
                                           : vault.createEntry({siteName,domain,username,password:plain,notes:''})
       await vault.flush()
       p.status='confirmed' → {ok:true}
     写入异常 → p.status='ignored'（fail-safe：不保留无法写入的密文）→ 返回 STORAGE_ERROR
  5) decision 里的 'save'/'update' 仅语义提示，实际以 p.mode 为准（防伪造）。
```

### 3.5 background 路由接入（对齐 MessageResponse 约定）

`BackgroundController.route()`（`background/index.ts` L75-156）新增 3 个 `case`：把 `body` 与 `tabId` 传给 `PendingStore` / `VaultManager` 新方法，统一用 `ok(data)` / `fail(ERROR_CODES.X)` 返回，与现有 case 风格一致。暂存类消息同样受 L31-33 的自动锁定重置逻辑覆盖（合法消息即续期）。

---

## 4. 新页面提示触发机制

### 4.1 content `start()` 的查询时机

`src/content/index.ts` `start()`（L209-236）在 `this.detectForms()` **之后**追加：

```ts
this.detectForms();
void this.queryPending();   // 新增：每个 content 实例只查一次
```

- **不额外延迟 DOM ready**：manifest `run_at: document_idle`（`manifest.ts` L53），`start()` 由 `bootstrap()` 在 `DOMContentLoaded` 后调用，DOM 已可用。
- **单次触发**：类字段 `private queriedPending = false`，`queryPending()` 入口置位，防止 `pageshow`/`MutationObserver` 再次触发重复查询。
- **与填充浮层互斥（B7）**：`queryPending()` 拿到 view 后，先 `hideAllFillOverlays()`（现有 L270-275）再弹保存浮层；同时 `SavePromptController` 内部 `onBeforeFillOverlay` 保持调用；`injectTrigger()`/`openOverlay()` 首行仍 `savePrompt.dismiss()`。
- **flowId 守卫**：QUERY 也用 `++flowId` 记录 token；`pagehide` 时 `dismiss()` 使在途 QUERY 失效——但 **`pagehide` 绝不 DECIDE、绝不删 pending**（pending 要留给新页面）。

### 4.2 防钓鱼域匹配（关键）

```
canConsume(p: PendingSave, url: string): boolean {
  const host = normalizeHost(url, true);          // punycode，防 IDN 同形
  if (!host) return false;
  return registrableDomain(host) === p.registrable; // eTLD+1 相等
}
```

- `evil-example.com` → `registrableDomain = 'evil-example.com'` ≠ `p.registrable='example.com'` → **不消费**。✓
- 登录跳转常见 `www.example.com → example.com / app.example.com`：eTLD+1 同为 `example.com` → 正常消费。✓
- **exact / subdomain 模式如何处理**：本暂存匹配**统一采用 eTLD+1 相等**，不读取 `settings.domainMatch`。理由：现有 `domain.ts::matches()` 在 `exact` 模式下 L88-94 本就先判 `storedRegistrable === currentRegistrable`，即 exact 已允许同可注册域子域；因此用 eTLD+1 相等与 v1 的 exact 语义完全一致、不放大风险，也不因 subdomain 模式额外放宽到跨可注册域。若未来要严格到 host 级，可在 `canConsume` 加 `host === p.domain`（P1 增强，本次不做）。

### 4.3 只提示一次 / 只保存一次

| 机制 | 保证 |
|------|------|
| STAGE 去重（2.2 步骤 4） | 同 tab+域+用户重复 submit 只建一个 pending |
| pending `status` 机 | DECIDE 后终态删除，QUERY 只认 `pending` → 已确认项不再提示 |
| DECIDE 幂等（3.4 步骤 2） | 同 pendingId 二次 DECIDE 返回 `NOT_FOUND` → **只保存一次** |
| content `queriedPending` flag + 浮层单例 | 一个页面实例只 QUERY 一次、同时最多一个浮层 |
| flowId + pagehide dismiss | 跳转中断的在途异步不渲染 |

---

## 5. 与现有 v1.1 机制的协调

| 既有机制 | 新方案如何兼容 | 是否需改 |
|----------|----------------|----------|
| **现有 submit 直接弹窗路径** | 见 1.4 选择 B：`SavePromptController.resolve()` 保留 VAULT_STATUS/MATCH_ENTRIES/Q3，**末尾改为 `stage()` 而非直接弹完等 CREATE/UPDATE**；`confirm()` 改为 `decide()`；浮层 handlers 从 `onSave→confirm` 改为 `onSave→decide(pendingId,'save')` | 改 `save-prompt.ts`（局部） |
| **B7 浮层互斥** | QUERY 弹窗前 `hideAllFillOverlays()`；`injectTrigger`/`openOverlay` 首行 `savePrompt.dismiss()` 不变；`onBeforeFillOverlay` 依赖注入不变 | 不改既有逻辑，queryPending 内复用 |
| **B5 FNV-1a 填充抑制** | 在原页 submit 的 `handleSubmit` 中 `matchesRecentFill` 命中即 `return`，**根本不发 STAGE** → 误填凭据不会被暂存 | 零改动 |
| **Q1 未解锁静默** | content `resolve()` 首段 `!status?.unlocked → finish()` 不变；background STAGE/QUERY 二次防御返回 skipped/null | 零改动（content）+ 新增防御 |
| **Q2 忽略会话级** | `decide('ignore')` 后：background 置 `ignored` 并删 pending（**跨跳转仍不提示，较 v1 增强**）；content 仍 `ignored.add(buildIgnoreKey(...))` 保持当前页语义；无新存储键 | 改 `ignore()` 增一条 DECIDE |
| **REQ-S06 注册/改密页跳过** | `extractSaveCandidate()` 的 `shouldSkipForm()` 返回 null 即 return，不 STAGE | 零改动 |
| **FNV 记录清理 / pagehide** | `pagehide` 仍 `clearLastFilled()`；但**不再让 pending 受页面销毁影响**（这是修复点） | 改 pagehide 语义注释 + 不删 pending |

**关于锚点的新问题（跳转后可能没有密码框）**：登录成功页往往无表单，`SaveOverlay` 当前强制 `anchor: HTMLInputElement` 定位（L157/201-212）。改造：`constructor(anchor: HTMLInputElement | null)`；`updatePosition()` 中 `anchor===null` 时面板固定视口上方居中（`left:calc(50% - 140px); top:24px`）。`FillOverlay` 不受影响（仍传必填 anchor）。`createOverlay` deps 类型放宽为 `(anchor: HTMLInputElement | null) => SaveOverlayLike`。`queryPending()` 取 `this.inputs.find(isVisible) ?? null` 作锚点。

---

## 6. 改动文件清单（最小变更）

### 6.1 新增文件

| 文件 | 职责 | 关键导出 |
|------|------|----------|
| `src/background/pending-store.ts` | 内存 `Map<pendingId, PendingSave>`；`set/get/query(tabId,url,now)/consume(pendingId,tabId)/removeByTab/clearAll/sweepExpired`；域匹配 `canConsume` | `PendingStore` |
| `tests/pending-store.test.ts` | 存储单测：TTL、tabId 隔离、域防钓鱼、状态机、幂等 | — |
| `tests/pending-flow.test.ts` | jsdom 端到端：submit→STAGE→模拟跳转→QUERY→DECIDE→断言 `pv.data` 密文且无明文 | — |

### 6.2 修改文件（行级）

| 文件 | 修改点 | 职责增量 |
|------|--------|----------|
| `src/core/constants.ts` | L11-27 `MESSAGE_TYPES` 加 3 个 type；加 `PENDING_TTL_MS = 300_000` | 协议枚举 + TTL 常量；`ERROR_CODES` **不改**（复用 NOT_FOUND/LOCKED/VALIDATION_ERROR/STORAGE_ERROR） |
| `src/core/types.ts` | 末尾加 `PendingSave` / `PendingSaveView` / `StageResult` / `PendingDecision` | 消息映射与 store 的类型来源 |
| `src/core/messages.ts` | L3-11 import 新类型；L27-43 `MessagePayloadMap` 加 3 条；L45-61 `MessageDataMap` 加 3 条 | 类型化消息协议；`isVaultMessage`/`requestVault` 零改 |
| `src/core/vault.ts` | 类内（L253 后）加 `sealForPending(plain)` / `unsealForPending(payload)`：分别 `encrypt(plain, this.requireKey())` / `decrypt(payload, this.requireKey())` | 用 sessionKey 加解密暂存密码；**不动 KDF/落盘逻辑** |
| `src/core/browser.ts` | `BrowserAdapter`/`HostGlobal` 加可选 `tabs`；`BrowserAPI` 加 `tabsOnRemoved(handler)`（宿主不支持则 no-op、不抛错，仿 `connect` L232-242） | 仅用于 tab 关闭清理；**不改 `onMessage` 签名（已传 sender）** |
| `src/background/index.ts` | ① `onMessage(message, sender?)`（L25）+ route 传 tabId；② 3 个新 case（L153 前）；③ `handleAlarm`/`LOCK`/`CHANGE_MASTER_PASSWORD`/`IMPORT_BACKUP` 加 `store.clearAll()`；④ `startBackground` L162 传 sender + 注册 `tabsOnRemoved` | 暂存路由 + 生命周期清理 |
| `src/content/save-prompt.ts` | 加字段 `pendingId`；`handleSubmit`→`stageAndPrompt`（发 STAGE，拿 view/pendingId，弹窗）；`resolve` 末尾改为调 `stage`；`confirm`→`decide(pendingId, decision)`（发 DECIDE，无明文）；`ignore` 加 DECIDE；`showPending(view,pendingId)` 供新页 QUERY 复用；`finish` 清 `pendingId` | 编排层从"页面内闭环"改为"暂存-消费" |
| `src/content/index.ts` | ① 新字段 `queriedPending`；② `start()` 加 `void this.queryPending()`；③ 新增 `queryPending()`；④ `handleSubmit` 改调 `stageAndPrompt`；⑤ `pagehide` 注释改为"不删 pending" | 提交入口 + 新页查询触发 |
| `src/content/overlay.ts` | 仅改 `SaveOverlay`：`anchor` 改可选、构造函数、`updatePosition` 加无锚点分支；`FillOverlay` **一行不改** | 跳转后无密码框时仍能显示浮层 |
| `tests/save-prompt.test.ts` | mock `request` 增加 3 个新 type 分支；断言 DECIDE payload **不含密码**、DECIDE 后同位不再写入 | 回归控制器契约 |
| `tests/__mocks__/browser.ts` | `dispatch(message, senderOverride?)` 支持注入 `{ tab:{id} }` 与 `tabs.onRemoved`；默认 sender 保持 `{id:'mock'}` 兼容旧测试 | tabId 隔离测试基座 |

### 6.3 明确零改动（复核用）

`src/core/crypto.ts`（`encrypt/decrypt` 已通用，直接复用）、`src/manifest.ts`（无新权限/host_permissions，tabs.onRemoved 不需权限）、`vite.config.ts`（无新入口，模块被 import 自动进 IIFE）、`package.json`/`tsconfig.json`/`vitest.config.ts`（无新依赖）、`src/content/save-fields.ts`（类型与纯函数不动）、`src/content/styles.ts`（浮层样式不动）、`popup.html`/`options.html`/`src/ui/**`（交互全在网页浮层）、`STORAGE_KEYS`（仍三键）。

---

## 7. 数据结构与接口（类图）

```mermaid
classDiagram
    direction LR

    class PendingSave {
        +string pendingId
        +number tabId
        +string domain
        +string registrable
        +string siteName
        +string username
        +EncryptedPayload sealedPassword
        +number maskedLength
        +string mode
        +string updateTargetId
        +string existingSiteName
        +number createdAt
        +string status
    }

    class PendingSaveView {
        +string pendingId
        +string mode
        +string site
        +string username
        +number maskedLength
        +string existingSiteName
    }

    class StageResult {
        +string status
        +string pendingId
        +PendingSaveView view
        +string reason
    }

    class PendingStore {
        -Map~string, PendingSave~ items
        +set(p PendingSave) void
        +get(id string) PendingSave
        +query(tabId number, url string, now number) PendingSaveView
        +consume(id string, tabId number) PendingSave
        +removeByTab(tabId number) void
        +clearAll() void
        +sweepExpired(now number) void
        -canConsume(p PendingSave, url string) boolean
    }

    class VaultManager {
        -CryptoKey sessionKey
        +sealForPending(plain string) Promise~EncryptedPayload~
        +unsealForPending(payload EncryptedPayload) Promise~string~
        +createEntry(input EntryInput) VaultEntry
        +updateEntry(id string, patch EntryPatch) VaultEntry
        +isUnlocked() boolean
    }

    class BackgroundController {
        -VaultManager vault
        -PendingStore pendingStore
        +onMessage(message unknown, sender unknown) Promise~MessageResponse~
        -route(type MessageType, payload unknown, tabId number) Promise~MessageResponse~
        +handleAlarm(name string) void
    }

    class SavePromptController {
        -string pendingId
        -SaveCandidate candidate
        -EntrySummary updateTarget
        -SaveOverlay overlay
        -string state
        -number flowId
        +stageAndPrompt(candidate SaveCandidate) Promise~void~
        +showPending(view PendingSaveView, pendingId string) void
        +decide(pendingId string, decision string) Promise~void~
        +queryAndPrompt(requester VaultRequester, anchor HTMLInputElement) Promise~void~
        +dismiss() void
        -stage(candidate SaveCandidate, view SavePromptView, target EntrySummary) Promise~void~
        -finish() void
    }

    class ContentController {
        -boolean queriedPending
        -SavePromptController savePrompt
        +start() void
        -handleSubmit(event Event) void
        -queryPending() Promise~void~
    }

    class SaveOverlay {
        -HTMLInputElement anchor
        +show(view SavePromptView, handlers SaveOverlayHandlers) void
        +updatePosition() void
        +dismiss() void
    }

    PendingStore o-- PendingSave : stores (ciphertext only)
    PendingSave ..> PendingSaveView : masked projection
    StageResult ..> PendingSaveView : carries
    BackgroundController --> PendingStore : owns
    BackgroundController --> VaultManager : seal/unseal + write
    SavePromptController ..> StageResult : consumes
    SavePromptController ..> PendingSaveView : renders
    ContentController --> SavePromptController : owns & drives
    SavePromptController --> SaveOverlay : creates one
```

---

## 8. 调用流程时序图（4 条）

### 8.1 ① 核心修复路径：登录提交 → 暂存 → 整页跳转 → 新页查询 → 弹浮层 → 确认保存

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant FM as 旧页登录表单
    participant CC as ContentController(旧页)
    participant SP as SavePromptController(旧页)
    participant B as requestVault
    participant BG as BackgroundController
    participant PS as PendingStore(内存)
    participant VM as VaultManager
    participant NP as 新页 ContentController
    participant OV as SaveOverlay(新页)

    U->>FM: 输入 alice/密码 点 Login
    FM->>CC: submit (捕获, 不 preventDefault)
    CC->>CC: extractSaveCandidate → B5/Q2 检查 → hideAllFillOverlays
    CC->>SP: stageAndPrompt(candidate)
    SP->>B: VAULT_STATUS
    B->>BG: onMessage
    BG-->>SP: {unlocked:true}
    SP->>B: MATCH_ENTRIES {url}
    BG-->>SP: {entries}
    SP->>SP: pickUpdateTarget → mode/view（Q3 原样）
    SP->>B: STAGE_PENDING {..., password(明文,唯一一次 IPC), mode, updateTargetId}
    B->>BG: onMessage(message, sender{tab.id:7})
    BG->>BG: sweepExpired + tabId=7 + isUnlocked
    BG->>VM: sealForPending(password) → AES-GCM(新IV)
    VM-->>BG: EncryptedPayload(密文)
    BG->>PS: set(PendingSave{sealedPassword, status:'pending'})
    BG-->>SP: {status:'staged', pendingId:'P1', view}
    SP->>OV: 旧页弹浮层(快速路径, handlers→decide(P1))
    Note over CC,FM: 页面正常跳转 → 旧 content/DOM 销毁，浮层消失（无所谓）
    NP->>NP: start() → detectForms() → queryPending()(仅一次)
    NP->>B: QUERY_PENDING {url:新页URL}
    B->>BG: onMessage(message, sender{tab.id:7})
    BG->>PS: query(7, url, now) → sweep + canConsume(eTLD+1相等)
    PS-->>BG: pending P1 → 脱敏 view(无密码/无密文)
    BG-->>NP: {pending: view}
    NP->>NP: hideAllFillOverlays + showPending(view, P1)
    NP->>OV: 新页弹浮层(锚点=可见密码框或居中) → 用户有充足时间
    U->>OV: 点击[保存]
    OV->>NP: decide(P1, 'save')
    NP->>B: DECIDE_PENDING {pendingId:'P1', decision:'save'}
    B->>BG: onMessage(message, sender{tab.id:7})
    BG->>PS: consume('P1', 7) → status='pending' → 置 confirmed
    BG->>VM: unsealForPending(sealedPassword) → 明文
    BG->>VM: createEntry/updateEntry → flush → pv.data 密文
    BG-->>NP: {ok:true}
    NP->>OV: dismiss + finish
    Note over BG,PS: P1 已终态；跳转后任何再次 QUERY 都返回 null
```

### 8.2 ② 快速路径：用户在实际跳转前于当前页确认 → 跳转后不重复提示

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant CC as ContentController
    participant SP as SavePromptController
    participant OV as SaveOverlay(当前页)
    participant BG as BackgroundController
    participant PS as PendingStore
    participant NP as 新页 ContentController

    U->>CC: 点 Login → submit → stageAndPrompt
    SP->>BG: STAGE_PENDING {password, ...}
    BG->>PS: set(P1, pending)
    BG-->>SP: {staged, P1, view}
    SP->>OV: 当前页弹浮层
    U->>OV: （登录响应尚未导航）立即点[保存]
    OV->>SP: decide(P1,'save')
    SP->>BG: DECIDE_PENDING {P1,'save'}
    BG->>PS: consume → confirmed（从活跃索引移除）
    BG->>BG: 解密 + createEntry + flush
    BG-->>SP: {ok:true}
    SP->>SP: finish(): pendingId=null, candidate=null
    Note over CC: 此后页面才发生跳转
    NP->>NP: start() → queryPending()
    NP->>BG: QUERY_PENDING {url}
    BG->>PS: query(tabId,url) → 无 pending（已 confirmed）
    BG-->>NP: {pending:null}
    NP-->>U: 不弹浮层（只保存一次、只提示一次）
```

### 8.3 ③ 分支：未解锁静默 / 跨域不消费 / TTL 过期 / 忽略 / tab 关闭 / 锁定

```mermaid
sequenceDiagram
    autonumber
    participant CC as ContentController
    participant BG as BackgroundController
    participant PS as PendingStore
    participant VM as VaultManager

    alt 分支 A：未解锁静默（Q1）
        CC->>BG: STAGE_PENDING
        BG->>VM: isUnlocked()
        VM-->>BG: false
        BG-->>CC: {status:'skipped', reason:'locked'}
        CC-->>CC: finish()，不暂存、不弹窗
    else 分支 B：跨域不消费（防钓鱼）
        Note over PS: 已存 P1{registrable:'example.com', tabId:7}
        CC->>BG: QUERY_PENDING {url:'evil-example.com', sender.tab.id:7}
        BG->>PS: query(7,'evil-example.com')
        PS->>PS: registrableDomain('evil-example.com')≠'example.com'
        PS-->>BG: null
        BG-->>CC: {pending:null}（绝不弹）
    else 分支 C：TTL 过期
        CC->>BG: QUERY_PENDING
        BG->>PS: sweepExpired(now) → createdAt 超 5 分钟 → 删除
        PS-->>BG: null
        BG-->>CC: {pending:null}
    else 分支 D：忽略（Q2）
        CC->>BG: DECIDE_PENDING {P1,'ignore'}
        BG->>PS: consume → status='ignored'
        BG-->>CC: {ok:true}
        CC->>CC: ignored.add(key)，本页同键不再提示
        Note over PS: 跨跳转也不再提示（增强）
    else 分支 E：tab 关闭 / 锁定
        BG->>PS: removeByTab(closedTabId) 或 clearAll()
        Note over PS: 密文即时销毁，fail-safe
    end
```

### 8.4 ④ B5 误报抑制 + B7 互斥（原样保留，不暂存）

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant FO as FillOverlay
    participant CC as ContentController
    participant SP as SavePromptController
    participant BG as BackgroundController

    U->>FO: 点🔐选条目 → fill()
    CC->>CC: lastFilled={域,用户名,指纹,at} + 5s 定时器
    CC->>SP: savePrompt.dismiss() (B7)
    U->>CC: 点 Login → submit
    CC->>CC: matchesRecentFill(lastFilled, candidate) === true
    CC-->>BG: 不发送任何暂存消息（直接 return）
    Note over CC,BG: 插件填充的密码被提交不暂存、不提示
```

---

# Part B：增量任务分解

## 9. 依赖包与任务列表

### 9.1 依赖包

**新增依赖：无。** 复用 Vite5 / TS5 / tldts6 / Vitest2 / jsdom24。新代码只用 `crypto.randomUUID()`（Web 标准，已有）、现有 `crypto.ts`/`domain.ts`/`vault.ts`。

### 9.2 任务列表（按依赖顺序，共 4 项）

> 存量项目迭代：`manifest`/`vite.config`/依赖声明均就绪且零改动。**T01 承担"增量基础设施"**（协议枚举 + 类型映射 + TTL 常量），为后续任务提供稳定契约。

#### T01 — 协议与类型契约（增量基础设施）

| 项 | 内容 |
|----|------|
| ID / 优先级 / 依赖 | T01 / P0 / 无 |
| 涉及文件 | `src/core/constants.ts`、`src/core/types.ts`、`src/core/messages.ts`、`tests/pending-store.test.ts`（先建骨架） |
| 实现要点 | 按 3.1 加 3 个 `MESSAGE_TYPES` + `PENDING_TTL_MS`；按 2.1/3.1 定义 `PendingSave`/`PendingSaveView`/`StageResult`/`PendingDecision`；`MessagePayloadMap`/`MessageDataMap` 加 6 条映射；`isVaultMessage`/`requestVault` 不动 |
| 验收 | `npm test` 全绿（旧测试不回归）；`isVaultMessage({type:'STAGE_PENDING',requestId:'x'})===true`；类型检查通过 |

#### T02 — Background 暂存核心（密文暂存 + 查询 + 解密写入 + 生命周期）

| 项 | 内容 |
|----|------|
| ID / 优先级 / 依赖 | T02 / P0 / T01 |
| 涉及文件 | `src/background/pending-store.ts`（新增）、`src/core/vault.ts`、`src/core/browser.ts`、`src/background/index.ts`、`tests/pending-store.test.ts` |
| 实现要点 | 按 2.1 实现 `PendingStore`（含 `canConsume` eTLD+1 判定、去重、TTL、tabId 隔离、终态幂等）；`vault.ts` 加两个薄封装（用 `requireKey`+`encrypt/decrypt`，不落盘）；`browser.ts` 加 `tabsOnRemoved`（宿主不支持 no-op）；`background/index.ts` 按 3.5 接 3 case + sender 透传 + 5 类清理 |
| 验收 | 单测：TTL 过期、tabId 隔离、evil-example.com 不消费、重复 STAGE 只建一个、二次 DECIDE `NOT_FOUND`；`pv.data` 写入为密文；锁定/关 tab 后 `store` 为空；background 无 `console`/`logger` |

#### T03 — Content 编排改造 + 浮层无锚点

| 项 | 内容 |
|----|------|
| ID / 优先级 / 依赖 | T03 / P0 / T01, T02 |
| 涉及文件 | `src/content/save-prompt.ts`、`src/content/index.ts`、`src/content/overlay.ts`、`tests/save-prompt.test.ts`、`tests/pending-flow.test.ts`（新增） |
| 实现要点 | 按 5 改造 `stageAndPrompt`/`showPending`/`decide`/`queryPending`；`resolve` 末尾改 `stage`；DECIDE payload **不含密码**；`queriedPending` flag；`pagehide` 不删 pending；`SaveOverlay` 支持 `anchor:null` 居中；`FillOverlay` 不改 |
| 验收 | 端到端：submit→STAGE→模拟导航→QUERY→DECIDE→`pv.data` 新增/更新且无明文；当前页先确认后跳转不重复提示；DECIDE payload 无密码子串；B5/B7/Q1/Q2/REQ-S06 既有测试全绿 |

#### T04 — 边界安全回归 + 双浏览器核对

| 项 | 内容 |
|----|------|
| ID / 优先级 / 依赖 | T04 / P1（随交付完成）/ T02, T03 |
| 涉及文件 | `tests/pending-store.test.ts`（追加）、`tests/pending-flow.test.ts`（追加）、`tests/__mocks__/browser.ts`、`tests/save-prompt.test.ts`（追加断言） |
| 实现要点 | mock 支持 `sender.tab.id` 与 `tabs.onRemoved`；按第 10.2 节逐条构造用例；断言 DOM/ShadowRoot/日志/IPC 无明文；grep 无 `fetch/XHR/console`；两浏览器 manifest 权限 diff 为空 |
| 验收 | `npm test` 全量绿；`npm run lint` 无新告警；`build:chrome`/`build:firefox` 成功且 manifest 无 `host_permissions`、仍三存储键 |

### 9.3 任务依赖图

```mermaid
graph LR
    T01["T01 协议与类型契约<br/>constants/types/messages"]
    T02["T02 Background 暂存核心<br/>pending-store/vault/browser/background"]
    T03["T03 Content 编排 + 浮层<br/>save-prompt/index/overlay"]
    T04["T04 边界安全回归<br/>tests + mock + 双浏览器"]

    T01 --> T02
    T01 --> T03
    T02 --> T03
    T02 --> T04
    T03 --> T04

    style T01 fill:#e3f2fd,stroke:#1565c0
    style T02 fill:#fff4e6,stroke:#e65100
    style T03 fill:#fce4ec,stroke:#c2185b
    style T04 fill:#e8f5e9,stroke:#2e7d32
```

---

## 10. 共享约定与 QA 测试要点

### 10.1 新增 type / 常量 / 字段名（工程师直接照抄）

| 类别 | 名称 | 值 / 定义 |
|------|------|-----------|
| 消息 type | `STAGE_PENDING` / `QUERY_PENDING` / `DECIDE_PENDING` | 加入 `MESSAGE_TYPES`（UPPER_SNAKE_CASE） |
| 常量 | `PENDING_TTL_MS` | `300_000` |
| 类型 | `PendingSave` / `PendingSaveView` / `StageResult` / `PendingDecision` | `core/types.ts` |
| 字段 | `pendingId`, `tabId`, `sealedPassword`, `maskedLength`, `mode`, `updateTargetId`, `status`, `createdAt` | `PendingSave` |
| payload 字段 | `password`（仅 STAGE）, `maskedLength`, `mode`, `updateTargetId`, `existingSiteName`, `decision` | 见 3.1 |
| 方法 | `sealForPending` / `unsealForPending` | `VaultManager` |
| 方法 | `set/get/query/consume/removeByTab/clearAll/sweepExpired` | `PendingStore` |
| 方法 | `stageAndPrompt` / `showPending` / `decide` / `queryPending` | `SavePromptController` / `ContentController` |
| 类字段 | `queriedPending`, `pendingId` | `ContentController` / `SavePromptController` |

**跨文件约定**：
- 命名沿用 v1.1（kebab-case 文件、PascalCase 类型、camelCase 成员、UPPER_SNAKE 常量）。
- 分层边界：`save-fields.ts` 纯函数（不动）、`save-prompt.ts` 编排（唯一持有明文与 pendingId）、`pending-store.ts` 状态（只存密文）、`overlay.ts` 渲染（只见 view）。
- 时间：`createdAt` 用 `Date.now()` 毫秒；条目 `updatedAt` 仍 ISO 8601 UTC 字典序。
- 错误码：不新增，复用 `NOT_FOUND`/`LOCKED`/`VALIDATION_ERROR`/`STORAGE_ERROR`。
- 安全：STAGE 是唯一含明文 IPC；DECIDE 只传 `pendingId`；`QUERY` data 绝不含密文/明文；background/content 新代码不写日志。
- 明文解除引用：`stage()` 在 STAGE 返回后把 `candidate=null`（明文驻留 <1s）；DECIDE 内明文仅局部。

### 10.2 QA 用例清单

| 组 | 用例 | 预期 |
|----|------|------|
| 密文暂存 | STAGE 后读 `PendingStore` | `sealedPassword` 为 AES-GCM 载荷 `{v:1,alg,iv,authTag,ct}`；**内存无明文字段**；storage keys 仍 3 个且无新键 |
| 核心修复 | 提交后立即整页跳转（模拟 content 销毁）→ 新页加载 | 新页弹保存浮层，掩码点数=密码长度；用户有充足时间点击 |
| 快速路径 | 跳转前在当前页点保存 | DECIDE 写入一次；跳转后新页不弹（QUERY 返回 null） |
| 只存一次 | STAGE 成功后再次 DECIDE 同 pendingId | 第二次返回 `NOT_FOUND`，条目总数不变 |
| 跨域防钓鱼 | 存 `example.com` 项，`evil-example.com` 页面 QUERY | 返回 null，不弹、不消费 |
| 子域合法 | 存 `www.example.com` 项，`app.example.com` QUERY | eTLD+1 相等 → 正常弹 |
| tabId 隔离 | tab7 暂存，tab8 同域 QUERY/DECIDE | 均不命中；跨窗口同样隔离 |
| TTL | 暂存后等待 >5 分钟再 QUERY | 返回 null；Map 项被 `sweepExpired` 清除 |
| 锁定清空 | 暂存后触发 `LOCK` / 自动锁定 alarm / 改主密码 / 导入备份 | `store.clearAll()`，QUERY 返回 null |
| 关 tab | 暂存后关闭该 tab | `removeByTab` 清除该 tab 全部 pending |
| 未解锁 Q1 | 锁定态提交 | STAGE 返回 skipped/locked，不暂存、不弹、无写消息 |
| B5 误报 | 🔐填充后 5s 内提交 | 不发 STAGE，不暂存；改密码再提交则正常暂存 |
| B7 互斥 | 新页填充候选浮层打开时 QUERY 命中 | 保存浮层出现前填充面板被隐藏；任一时刻仅一个面板 |
| Q2 忽略 | 新页点[忽略] | DECIDE ignore；本页同键不再提示；跨跳转也不提示；无新存储键 |
| REQ-S06 | 注册/改密页提交 | `extractSaveCandidate` 返回 null，不发 STAGE |
| 更新 Q3 | 同域同账号（大小写差异）、多条同账号 | 走 update；只改 password，取 `updatedAt` 最近一条；条目数不变 |
| 无密码框锚点 | 跳转成功页无表单 | 浮层以居中 fallback 显示，不报错 |
| 明文不泄漏 | 检查 STAGE 之外所有 IPC、DOM、ShadowRoot、日志 | 仅 STAGE payload 含明文；其余无该子串；源码无 `console`/`fetch`/`XHR`/`sendBeacon` |
| 零网络 | DevTools Network + 源码 grep | 零请求 |
| 双浏览器 | `build:chrome` / `build:firefox` 加载 | 行为一致；manifest 无 `host_permissions`；仍三存储键；SW 回收后 fail-safe 无泄露 |

### 10.3 边界与安全落点汇总

| 落点 | 保证机制 |
|------|----------|
| 密文暂存加密细节 | sessionKey AES-256-GCM，每次新 IV(12B)、tag(128bit)，载荷格式同 `{v,alg,iv,authTag,ct}` |
| 明文只在 STAGE 出现一次 | DECIDE 不含明文；后台解密后直传写入函数；源 content 的 `candidate` 在 STAGE 后置 null |
| background 日志 | 新代码不 import logger、不 `console.*` |
| DOM/ShadowRoot 只见掩码 | `PendingSaveView.maskedLength:number` → `maskPassword()`；`textContent` 写入 |
| tabId 串号防护 | 全部从 `sender.tab.id` 取；`query`/`consume` 强制 `p.tabId===tabId` |
| SW 回收 fail-safe | 内存 Map 丢失即丢提示，不泄露、不误写；可接受 |
| 锁定即清空 | `handleAlarm`/`LOCK`/改密/导入备份 → `clearAll()` |
| 多标签页 | 每 tab 独立 pending（tabId 隔离），互不消费 |
| SPA 不跳转 | 无导航时当前页快速路径浮层保留，暂存作兜底不受影响；新方案仍覆盖 |
| 同域名多账号更新 | Q3 仍用 `pickUpdateTarget`（registrable + 用户名忽略大小写 + updatedAt 最近），在 content 原样执行 |

---

## 11. 待明确事项

**阻塞编码的问题：无。** 主理人已拍板「跳转后继续提示」，本文按此实现；以下为**非阻塞既定假设**，工程师照做无需确认：

| # | 假设 | 依据 / 影响 |
|---|------|-------------|
| A1 | 分工采用方案 X（Q1/Q3/B5 判定留 content，background 只暂存/查询/解密写入） | 最小变更、既有测试零改语义、明文不进写入 IPC |
| A2 | 当前页也弹 + 暂存兜底（选择 B），写路径只有 DECIDE 一条 | 去重集中在 pending 状态机，杜绝双写 |
| A3 | 暂存域匹配统一 eTLD+1 相等，不读 `settings.domainMatch` | 与 v1 `matches()` 的 exact 语义一致，防钓鱼且不放大风险 |
| A4 | tab 关闭清理用 `tabsOnRemoved`；宿主不支持则 no-op，退化到 TTL（安全等价） | 兼顾双浏览器与最小权限；manifest 不改 |
| A5 | 忽略跨跳转仍生效（background 删 pending），较 v1 会话级增强 | 用户明确忽略后本次导航链不再提示，符合预期 |
| A6 | 跳转后无密码框时浮层居中显示（`anchor:null`） | 登录成功页常无表单；不影响 FillOverlay |
| A7 | 写入失败置 ignored 并删 pending，不重试 | 与 v1「写失败 finish」一致，避免失败密文长期驻留 |

> 若 PM 后续要求"忽略仅页面会话、刷新即恢复"的严格 v1 语义，需把 DECIDE(ignore) 改为只写 content 内存 ignored、不删 background pending——但这会使跳转后再次提示，与本 Bug 修复目标冲突，故本次采用 A5。
