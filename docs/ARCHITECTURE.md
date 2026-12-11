# 系统架构设计 + 任务分解 — 本地密码管理器浏览器插件

| 项目 | 内容 |
|------|------|
| 文档类型 | 系统架构设计（Architecture Design）+ 任务分解（Task Breakdown） |
| 项目代号 | `local_password_vault_extension` |
| 版本 | v1.0 |
| 输入 | 许清楚（PM）产出的 PRD.md + 主理人齐活林拍板的 8 项关键决策 |
| 作者 | 高见远（Gao）· 架构师 |
| 目标根目录 | `password-vault/` |
| 下游 | 工程师按本文第 7 节任务列表编码；QA 按本文验收要点测试 |

> 本文是后续编码的**唯一技术依据**。所有「待确认问题 Q1–Q9」均已在主理人决策中拍板，本文中不再列为阻塞项。

---

# Part A：系统设计

## 1. 实现方案与框架选型

### 1.1 核心技术难点与对策

| # | 难点 | 对策 |
|---|------|------|
| D1 | MV3 Service Worker 非持久、禁止 `eval`/远程代码、CSP 严格 | 所有加密逻辑用 **Web Crypto 原生 API** 写成纯 TS 模块（无动态代码）；编译为 **IIFE 单文件** background，Chrome 作为 `service_worker`、Firefox 作为 `background.scripts` 共用同一产物 |
| D2 | 主密码/派生密钥不得持久化，锁定即清零 | 唯一持有者是 **background 内存变量** `VaultManager.sessionKey`；`lock()` 与 SW 终止时置 `null` 并清空缓存；`storage.local` 只存盐 + 密文 + 设置 |
| D3 | SW 被浏览器回收导致密钥丢失 | 采用 **fail-safe 自动锁定**：SW 终止 = 保险箱锁定（安全优先）。popup 打开时建立长连接 port 保持 SW 存活；解锁态下任意消息重置自动锁定计时 |
| D4 | 加密模块需被 background / popup / content script 共用 | 加密逻辑**只在 background 执行**（唯一可信执行点）；content script 与 popup 通过消息协议调用；纯工具（密码生成、域名匹配）作为无状态模块可被各端直接 import |
| D5 | Chrome `chrome.*` 回调 vs Firefox `browser.*` Promise | 统一走 `src/core/browser.ts` 兼容层，**全项目禁止直接调用 `chrome.*`/`browser.*`**；Chrome 回调 Promise 化，Firefox 直接使用 |
| D6 | 域名精确匹配（eTLD+1）且防钓鱼 | 引入纯离线库 `tldts` 计算可注册域；`exact` 模式比较 eTLD+1，`subdomain` 模式额外允许父域→子域匹配 |
| D7 | 零网络请求可验证 | 源码禁用 `fetch`/`XHR`/`WebSocket`/`eval`；HTML/CSS 无外链；依赖全部构建期内联；QA 用 grep + 抓包双重验证 |
| D8 | SPA 多视图（解锁/列表/编辑/生成器/设置） | 不引入 router，用顶层 `view` 状态机切换，减少依赖与体积（popup 启动 ≤3s） |

### 1.2 框架与库选型

| 层 | 选型 | 版本策略 | 理由 |
|----|------|----------|------|
| 构建 | Vite 5 + `@vitejs/plugin-react` | `^5.4` / `^4.3` | 原生多入口 rollup 配置，manifest 用插件生成，无需 CRXJS（避免其对 Firefox 的耦合与额外复杂度） |
| UI | React 18 + TypeScript 5 | `^18.3` / `^5.5` | 团队默认栈，组件化利于拆分 |
| 组件库 | MUI 5 + Emotion | `^5.16` / `^11.13` | 现成表单/滑块/对话框，缩短实现；本地打包无 CDN |
| 样式 | Tailwind CSS 3 | `^3.4` | 快速布局；**关闭 preflight** 避免与 MUI CssBaseline 冲突 |
| 加密 | Web Crypto API（原生） | 浏览器内置 | PBKDF2-SHA256(600k) + AES-256-GCM；无第三方加密依赖，符合决策 |
| 域名 | `tldts` | `^6.1` | 纯 JS、离线 PSL，构建期内联，运行时零网络 |
| ID | `crypto.randomUUID()` | 原生 | 无需 uuid 依赖 |
| 测试 | Vitest + jsdom | `^2.0` / `^24` | 与 Vite 共享配置，mock `chrome.storage` 即可测核心逻辑 |

### 1.3 分层架构

```mermaid
flowchart TB
    subgraph UI["UI 层 (React SPA)"]
        P["PopupApp"]
        O["OptionsApp"]
        C["通用组件<br/>Unlock/List/Editor/Generator/Settings"]
    end
    subgraph CT["内容脚本层 (Content Script)"]
        CS["ContentController<br/>表单检测 + Shadow DOM 浮层 + 填充"]
    end
    subgraph MSG["消息协议层 (src/core/messages.ts)"]
        M["VaultMessage / MessageResponse<br/>类型化 sendMessage"]
    end
    subgraph BG["后台层 (Background / Service Worker)"]
        BC["BackgroundController<br/>消息路由 + 自动锁定"]
        VM["VaultManager<br/>唯一密钥持有者 + CRUD"]
    end
    subgraph CORE["纯工具层 (无状态、可复用)"]
        CR["CryptoService (Web Crypto)"]
        DM["DomainMatcher (tldts)"]
        PG["PasswordGenerator"]
        BA["BrowserAPI 兼容层"]
    end
    subgraph ST["存储 (chrome.storage.local)"]
        S1["pv.meta (KDF盐/迭代)"]
        S2["pv.data (AES-GCM密文)"]
        S3["pv.settings"]
    end

    P --> C --> M
    O --> C
    CS --> M
    M --> BC --> VM --> CR
    BC --> DM
    BC --> BA
    VM --> BA
    VM --> CR
    BA --> S1 & S2 & S3
    CS --> PG
    P --> PG

    style BG fill:#fff4e6,stroke:#e65100
    style CORE fill:#e8f5e9,stroke:#2e7d32
    style ST fill:#e3f2fd,stroke:#1565c0
```

### 1.4 多入口构建策略

`vite.config.ts` 通过 `rollupOptions.input` 定义 4 个入口，按 `mode`（`chrome` / `firefox`）生成不同 manifest：

| 入口文件 | 产物 | 目标角色 | 模块格式 |
|----------|------|----------|----------|
| `popup.html` → `src/ui/popup/main.tsx` | `popup.html` + JS/CSS | Popup SPA | ES Module（HTML `<script type=module>`） |
| `options.html` → `src/ui/options/main.tsx` | `options.html` + JS/CSS | 设置页 SPA | ES Module |
| `src/background/index.ts` | `assets/background.js` | Service Worker / Background | **IIFE**（两浏览器共用） |
| `src/content/index.ts` | `assets/content.js` | 内容脚本 | **IIFE** |

- 构建命令：`vite build --mode chrome` → `dist/chrome/`；`vite build --mode firefox` → `dist/firefox/`。
- `src/manifest.ts` 导出 `getManifest(target)`，通过 Vite 插件 `closeBundle` 将 `manifest.json` 写入对应 `dist/` 目录。
- **Manifest 差异适配**：

| 字段 | Chrome/Edge (MV3) | Firefox (MV3) |
|------|-------------------|---------------|
| `manifest_version` | 3 | 3 |
| `background` | `{ "service_worker": "assets/background.js" }` | `{ "scripts": ["assets/background.js"] }` |
| `action` | `action.default_popup` | `action.default_popup` + `browser_specific_settings.gecko` |
| 扩展 ID | 无 | `browser_specific_settings.gecko.id`（固定邮箱式 ID） |
| `permissions` | `storage`, `alarms`, `activeTab`, `scripting` | 同上 |
| `content_scripts.matches` | `["<all_urls>"]` | 同左 |
| `host_permissions` | **不声明**（零外发请求，注入由 content_scripts 声明完成） | 同左 |
| `content_security_policy` | 默认 MV3 CSP；无远程脚本 | 同左 |

### 1.5 加密模块共享策略

- `src/core/crypto.ts` 是**无状态纯函数模块**，仅依赖 Web Crypto，不引用任何浏览器 API。
- **唯一调用方**是 background 中的 `VaultManager`：popup / content script 一律通过 `VaultMessage` 请求 background 完成加解密，明文密码只在消息响应中短暂回到调用方内存。
- `src/core/passwordGenerator.ts` 与 `src/core/domain.ts` 是无密钥的纯工具，可分别被 popup（生成器 UI）与 background（域名匹配）直接 import，打包时会被复制进各自 bundle（无副作用）。
- 内存约定：`VaultManager.sessionKey` 与 `VaultManager.cache` 仅在解锁期间非空；`lock()` 时 `sessionKey = null; cache = null`，并触发 GC 友好赋值。

---

## 2. 文件列表（相对 `password-vault/`）

### 2.1 构建与配置

| 文件 | 职责 |
|------|------|
| `package.json` | 依赖声明、`dev`/`build:chrome`/`build:firefox`/`test`/`lint` 脚本 |
| `tsconfig.json` | TS 编译选项，含 DOM / chrome 类型与路径别名 `@/*` → `src/*` |
| `vite.config.ts` | 多入口、多 mode、manifest 生成插件、IIFE 输出配置 |
| `vitest.config.ts` | 测试环境 jsdom、setupFiles |
| `tailwind.config.ts` | 关闭 `corePlugins.preflight`，content 指向 HTML/TSX |
| `postcss.config.js` | Tailwind + autoprefixer |
| `.eslintrc.cjs` | 规则：`no-restricted-globals` 禁 `fetch`/`eval`；TS 插件 |
| `.gitignore` | 忽略 node_modules / dist / .DS_Store |
| `popup.html` | Popup 入口 HTML（挂载点 + `src/ui/popup/main.tsx`） |
| `options.html` | 设置页入口 HTML（挂载点 + `src/ui/options/main.tsx`） |
| `src/manifest.ts` | `getManifest(target)` 生成两浏览器 manifest；Vite 插件写出 |

### 2.2 核心层 `src/core/`

| 文件 | 职责 |
|------|------|
| `src/core/types.ts` | 全部类型：`VaultEntry`/`EntrySummary`/`VaultData`/`KdfParams`/`EncryptedPayload`/`VaultMeta`/`Settings`/`BackupFile`/`GeneratorOptions` |
| `src/core/constants.ts` | 存储 key、消息类型枚举、错误码、默认设置、KDF 常量、加密格式常量 |
| `src/core/browser.ts` | Chrome/Firefox 兼容层：Promise 化 storage/runtime/alarms/action，统一导出 `BrowserAPI` |
| `src/core/crypto.ts` | PBKDF2 派生、AES-256-GCM 加解密、payload 编码/解码、随机字节 |
| `src/core/domain.ts` | 域名规范化、eTLD+1 计算（`tldts`）、`exact`/`subdomain` 匹配 |
| `src/core/passwordGenerator.ts` | 强密码生成（加权字符池）、熵值计算、强度分级 |
| `src/core/vault.ts` | `VaultManager` 类：初始化/解锁/锁定 + 条目 CRUD + 备份导入导出 + 持久化 |
| `src/core/messages.ts` | 消息协议：`VaultMessage`/`MessageResponse` 类型、类型化 `sendMessage` 工具 |
| `src/core/clipboard.ts` | 复制 + 30 秒清剪贴板（P1，用 `setTimeout` + 可取消句柄） |
| `src/core/logger.ts` | 受控调试日志（生产构建关闭，禁止输出任何明文/密钥） |

### 2.3 后台与内容脚本

| 文件 | 职责 |
|------|------|
| `src/background/index.ts` | Background 入口：消息路由、自动锁定（`alarms`）、活动重置、保持会话 |
| `src/content/index.ts` | 内容脚本入口：表单检测、注入图标、消息交互、填充调度 |
| `src/content/overlay.ts` | Shadow DOM 浮层：候选列表渲染、点击填充、未解锁提示 |
| `src/content/styles.ts` | 注入 Shadow DOM 的 CSS 字符串（隔离宿主页面样式） |

### 2.4 UI 层 `src/ui/`

| 文件 | 职责 |
|------|------|
| `src/ui/popup/main.tsx` | Popup React 挂载入口（T01 脚手架，T04 填充） |
| `src/ui/options/main.tsx` | 设置页 React 挂载入口（T01 脚手架，T04 填充） |
| `src/ui/PopupApp.tsx` | Popup 根组件 + `view` 状态机 |
| `src/ui/OptionsApp.tsx` | 设置页根组件 |
| `src/ui/theme.ts` | MUI 主题（配色、字体、圆角） |
| `src/ui/index.css` | Tailwind 指令 + 全局样式（宽度 360px 等） |
| `src/ui/hooks/useVault.ts` | 封装所有 vault 消息的 React Hook，含 loading/error 状态 |
| `src/ui/hooks/useSettings.ts` | 设置读写 Hook |
| `src/ui/components/UnlockView.tsx` | 解锁 / 首次设置主密码（含确认、强度提示、零知识警示） |
| `src/ui/components/EntryList.tsx` | 凭据列表 + 搜索 + 排序 + 复制/编辑/删除 |
| `src/ui/components/EntryEditor.tsx` | 新增/编辑条目表单（含显隐、生成器入口、强度条） |
| `src/ui/components/GeneratorPanel.tsx` | 密码生成器（长度滑块、字符复选、熵值、重新生成/使用） |
| `src/ui/components/SettingsView.tsx` | 设置页（改主密码、自动锁定、匹配规则、KDF 展示、导入导出、主题） |
| `src/ui/components/StrengthMeter.tsx` | 通用强度指示（弱/中/强） |
| `src/ui/components/ConfirmDialog.tsx` | 通用确认弹窗（删除、覆盖等关键操作） |

### 2.5 测试 `tests/`

| 文件 | 职责 |
|------|------|
| `tests/__mocks__/browser.ts` | 内存版 `chrome.storage` / `runtime.sendMessage` mock |
| `tests/crypto.test.ts` | KDF 确定性、加解密往返、篡改检测、格式校验 |
| `tests/domain.test.ts` | eTLD+1 规范化、exact/subdomain 匹配、防钓鱼 |
| `tests/passwordGenerator.test.ts` | 长度、字符集、熵值 ≥80bit（16 位默认） |
| `tests/vault.test.ts` | VaultManager CRUD、锁定清零、错误密码、持久化格式 |
| `tests/integration.test.ts` | 消息协议端到端：setup→unlock→CRUD→lock 全链路（mock 存储） |

---

## 3. 数据结构与接口（类图）

### 3.1 类图

```mermaid
classDiagram
    direction LR

    class VaultEntry {
        +string id
        +string siteName
        +string domain
        +string username
        +string password
        +string notes
        +string createdAt
        +string updatedAt
    }

    class EntrySummary {
        +string id
        +string siteName
        +string domain
        +string username
        +string updatedAt
    }

    class VaultData {
        +number schemaVersion
        +VaultEntry[] entries
    }

    class KdfParams {
        +string alg
        +number iterations
        +string salt
        +number keyLength
    }

    class EncryptedPayload {
        +number v
        +string alg
        +string iv
        +string authTag
        +string ct
    }

    class VaultMeta {
        +number schemaVersion
        +KdfParams kdf
        +string createdAt
        +string updatedAt
    }

    class Settings {
        +number autoLockMinutes
        +string domainMatch
        +boolean autoFillEnabled
        +number clipboardClearSeconds
        +string theme
    }

    class BackupFile {
        +string format
        +number version
        +KdfParams kdf
        +EncryptedPayload payload
        +string exportedAt
    }

    class CryptoService {
        <<module>>
        +generateSalt() string
        +deriveKey(password, kdfParams) Promise~CryptoKey~
        +encrypt(plainText, key) Promise~EncryptedPayload~
        +decrypt(payload, key) Promise~string~
        +randomBytes(len) Uint8Array
    }

    class VaultManager {
        -CryptoKey sessionKey
        -VaultData cache
        -VaultMeta meta
        -Settings settings
        +isInitialized() Promise~boolean~
        +isUnlocked() boolean
        +setupMasterPassword(password) Promise~void~
        +unlock(password) Promise~void~
        +lock() void
        +listSummaries() EntrySummary[]
        +getEntry(id) VaultEntry
        +createEntry(input) VaultEntry
        +updateEntry(id, patch) VaultEntry
        +deleteEntry(id) void
        +changeMasterPassword(oldPwd, newPwd) Promise~void~
        +exportBackup() Promise~BackupFile~
        +importBackup(file, password) Promise~void~
        +getSettings() Settings
        +updateSettings(patch) Settings
        -persist() Promise~void~
        -assertUnlocked() void
    }

    class BrowserAPI {
        <<module>>
        +storageGet(key) Promise~any~
        +storageSet(obj) Promise~void~
        +sendMessage(msg) Promise~any~
        +onMessage(handler) void
        +alarmsCreate(name, opts) Promise~void~
        +alarmsOnAlarm(handler) void
        +getURL(path) string
        +getManifest() any
        +getPlatform() string
    }

    class DomainMatcher {
        <<module>>
        +normalizeHost(input) string
        +registrableDomain(host) string
        +matches(entryDomain, url, mode) boolean
    }

    class PasswordGenerator {
        <<module>>
        +generate(opts) string
        +entropyBits(password, opts) number
        +strength(password) string
    }

    class VaultMessage {
        +string type
        +any payload
        +string requestId
    }

    class MessageResponse {
        +boolean ok
        +any data
        +string errorCode
    }

    class BackgroundController {
        -VaultManager vault
        -number lockAlarmName
        +onMessage(msg, sender) Promise~MessageResponse~
        +resetAutoLock() void
        +scheduleAutoLock() void
        +handleMatchRequest(url) Promise~EntrySummary[]~
    }

    class ContentController {
        -HTMLInputElement[] inputs
        +detectForms() void
        +injectTrigger(input) void
        +openOverlay(anchor, matches) void
        +fill(usernameInput, passwordInput, entry) void
        +autoFillIfSingle(url) void
    }

    VaultData "1" *-- "0..*" VaultEntry
    VaultData "1" ..> "0..*" EntrySummary : projects
    VaultMeta "1" --> "1" KdfParams
    BackupFile "1" --> "1" KdfParams
    BackupFile "1" --> "1" EncryptedPayload
    VaultManager --> CryptoService : uses
    VaultManager --> BrowserAPI : persists via
    VaultManager "1" o-- "1" VaultData : caches in memory
    VaultManager "1" o-- "1" VaultMeta : holds
    VaultManager "1" o-- "1" Settings : holds
    BackgroundController --> VaultManager : owns
    BackgroundController --> DomainMatcher : uses
    BackgroundController --> BrowserAPI : message bus
    BackgroundController ..> VaultMessage : consumes
    BackgroundController ..> MessageResponse : returns
    ContentController --> BrowserAPI : messages
    ContentController ..> VaultMessage : sends
    CryptoService ..> EncryptedPayload : produces
```

### 3.2 核心类型字段说明

| 类型 | 字段 | 类型 | 说明 |
|------|------|------|------|
| **VaultEntry** | `id` | string | `crypto.randomUUID()`，不可变 |
| | `siteName` | string | 站点显示名，1–100 字符 |
| | `domain` | string | 规范化主机名（小写、去 scheme/port/路径，保留 `www.` 由匹配层处理） |
| | `username` | string | 登录用户名 |
| | `password` | string | 明文，**仅在内存 VaultData 中存在**，落盘前整体加密 |
| | `notes` | string | 备注，≤500 字符 |
| | `createdAt` / `updatedAt` | string | ISO 8601 UTC |
| **KdfParams** | `alg` | `'PBKDF2-SHA256'` | 固定 |
| | `iterations` | number | **600000**（常量，不可低于此值） |
| | `salt` | string | 16 字节随机盐，base64 |
| | `keyLength` | number | 256（bits） |
| **EncryptedPayload** | `v` | number | 载荷格式版本 = 1 |
| | `alg` | `'AES-256-GCM'` | 固定 |
| | `iv` | string | 12 字节随机 IV，base64 |
| | `authTag` | string | 16 字节认证标签，base64（从 Web Crypto 输出末尾切分） |
| | `ct` | string | 密文，base64（**不含** authTag） |
| **VaultMeta** | `schemaVersion` | number | 1 |
| | `kdf` | KdfParams | 派生参数 |
| | `createdAt` / `updatedAt` | string | ISO 8601 UTC |
| **Settings** | `autoLockMinutes` | `1\|5\|15\|30` | 默认 **5** |
| | `domainMatch` | `'exact'\|'subdomain'` | 默认 **`exact`** |
| | `autoFillEnabled` | boolean | 默认 **false**（一键填充为默认） |
| | `clipboardClearSeconds` | number | 默认 30 |
| | `theme` | `'system'\|'light'\|'dark'` | 默认 `system`（P2 预留字段） |
| **BackupFile** | `format` | `'pv-backup'` | 固定 |
| | `version` | number | 1 |
| | `kdf` / `payload` / `exportedAt` | — | 用新随机 IV 重新加密的 VaultData |

### 3.3 存储布局（`chrome.storage.local`，仅 3 个 key）

| Key | 值类型 | 内容 | 敏感性 |
|-----|--------|------|--------|
| `pv.meta` | VaultMeta | KDF 算法/迭代/盐（**盐可明文存**）、版本、时间戳 | 低 |
| `pv.data` | EncryptedPayload | 整份 VaultData 的 AES-GCM 密文（含 IV/authTag） | 高（密文） |
| `pv.settings` | Settings | 自动锁定时长、匹配规则、自动填充开关等 | 低 |

> **绝不**存储：主密码、派生 CryptoKey、明文 VaultData、明文密码。

### 3.4 跨模块消息协议（`src/core/messages.ts`）

**统一信封**：请求 `{ type, payload?, requestId }`；响应 `{ ok, data?, errorCode? }`。全部通过 `BrowserAPI.sendMessage()` 发送，返回 Promise。

| `type` | 方向 | payload | 成功响应 `data` | 主要错误码 |
|--------|------|---------|-----------------|-----------|
| `VAULT_STATUS` | popup/content → bg | — | `{initialized:boolean, unlocked:boolean}` | — |
| `SETUP_MASTER_PASSWORD` | popup → bg | `{password:string}` | `{ok:true}` | `ALREADY_INITIALIZED`, `WEAK_PASSWORD`, `STORAGE_ERROR` |
| `UNLOCK` | popup → bg | `{password:string}` | `{ok:true}` | `NOT_INITIALIZED`, `INVALID_PASSWORD`, `LOCKED` |
| `LOCK` | popup → bg | — | `{ok:true}` | — |
| `LIST_ENTRIES` | popup → bg | — | `{entries:EntrySummary[]}` | `LOCKED` |
| `GET_ENTRY` | popup/content → bg | `{id:string}` | `{entry:VaultEntry}` | `LOCKED`, `NOT_FOUND` |
| `CREATE_ENTRY` | popup → bg | `{entry:Omit<VaultEntry,'id'|'createdAt'|'updatedAt'>}` | `{entry:VaultEntry}` | `LOCKED`, `VALIDATION_ERROR` |
| `UPDATE_ENTRY` | popup → bg | `{id:string, patch:Partial<...>}` | `{entry:VaultEntry}` | `LOCKED`, `NOT_FOUND` |
| `DELETE_ENTRY` | popup → bg | `{id:string}` | `{ok:true}` | `LOCKED`, `NOT_FOUND` |
| `MATCH_ENTRIES` | content → bg | `{url:string}` | `{entries:EntrySummary[]}` | `LOCKED` |
| `GET_SETTINGS` | popup → bg | — | `{settings:Settings}` | — |
| `UPDATE_SETTINGS` | popup → bg | `{patch:Partial<Settings>}` | `{settings:Settings}` | `VALIDATION_ERROR` |
| `CHANGE_MASTER_PASSWORD` | popup → bg | `{oldPassword, newPassword}` | `{ok:true}` | `INVALID_PASSWORD`, `WEAK_PASSWORD` |
| `EXPORT_BACKUP` | popup → bg | — | `{backup:BackupFile}` | `LOCKED` |
| `IMPORT_BACKUP` | popup → bg | `{backup:BackupFile, password:string}` | `{imported:number}` | `INVALID_BACKUP`, `INVALID_PASSWORD` |

**约定**：background 每收到一条合法消息即调用 `resetAutoLock()`；`LOCKED` 错误触发 UI 跳转解锁页；所有明文响应仅在调用方内存中短期存在。

### 3.5 加密格式约定（关键）

```
PBKDF2:  CryptoKey = subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveKey'])
          → subtle.deriveKey({name:'PBKDF2', salt, iterations:600000, hash:'SHA-256'},
                             baseKey, {name:'AES-GCM', length:256}, false, ['encrypt','decrypt'])

Encrypt: iv = randomBytes(12)
         raw = subtle.encrypt({name:'AES-GCM', iv, tagLength:128}, key, TextEncoder(JSON(VaultData)))
         authTag = raw.slice(raw.length - 16)      // Web Crypto 将 tag 拼在末尾
         ct      = raw.slice(0, raw.length - 16)
         payload = { v:1, alg:'AES-256-GCM', iv:b64(iv), authTag:b64(authTag), ct:b64(ct) }

Decrypt: 校验 payload.v === 1 && payload.alg === 'AES-256-GCM'
         raw = concat(b64dec(ct), b64dec(authTag))
         plain = subtle.decrypt({name:'AES-GCM', iv:b64dec(iv), tagLength:128}, key, raw)
```

---

## 4. 程序调用流程（时序图）

### 4.1 流程一：首次设置主密码并落盘

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant UI as Popup UnlockView
    participant H as useVault Hook
    participant B as BrowserAPI 消息
    participant BG as BackgroundController
    participant VM as VaultManager
    participant CR as CryptoService
    participant ST as storage.local

    U->>UI: 输入主密码两次 点击创建
    UI->>UI: 校验长度≥8 两次一致 强度提示
    UI->>H: setupMasterPassword(password)
    H->>B: sendMessage SETUP_MASTER_PASSWORD
    B->>BG: onMessage
    BG->>VM: isInitialized()
    VM->>ST: get pv.meta
    ST-->>VM: undefined
    VM-->>BG: false
    BG->>VM: setupMasterPassword(password)
    VM->>CR: generateSalt 16字节
    CR-->>VM: salt base64
    VM->>CR: deriveKey password PBKDF2-SHA256 600k salt
    CR-->>VM: CryptoKey AES-256-GCM 仅内存
    VM->>VM: 构造 VaultData entries 为空
    VM->>CR: encrypt JSON VaultData key
    CR-->>VM: EncryptedPayload v1 iv authTag ct
    VM->>ST: set pv.meta 和 pv.data
    ST-->>VM: ok
    VM->>VM: sessionKey=key cache=VaultData 写入内存
    BG->>BG: resetAutoLock 启动5分钟计时
    BG-->>B: ok true
    B-->>H: ok true
    H-->>UI: 标记 unlocked 切换列表页
    UI-->>U: 显示空列表 创建成功提示
```

### 4.2 流程二：解锁并查看凭据

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant UI as Popup UnlockView
    participant H as useVault Hook
    participant B as BrowserAPI 消息
    participant BG as BackgroundController
    participant VM as VaultManager
    participant CR as CryptoService
    participant ST as storage.local

    U->>UI: 打开popup 输入主密码 点击解锁
    UI->>H: unlock(password)
    H->>B: sendMessage UNLOCK
    B->>BG: onMessage
    BG->>VM: unlock(password)
    VM->>ST: get pv.meta 和 pv.data
    ST-->>VM: meta kdf salt 与 payload
    VM->>CR: deriveKey password meta.kdf
    CR-->>VM: CryptoKey
    VM->>CR: decrypt payload key
    alt 认证失败 密码错误
        CR-->>VM: OperationError
        VM-->>BG: error INVALID_PASSWORD
        BG-->>B: ok false errorCode INVALID_PASSWORD
        B-->>UI: 显示主密码错误
    else 解密成功
        CR-->>VM: VaultData 明文仅内存
        VM->>VM: sessionKey=key cache=VaultData
        BG->>BG: scheduleAutoLock 默认5分钟
        BG-->>B: ok true
        B-->>UI: 切换列表页
        UI->>H: listEntries
        H->>B: sendMessage LIST_ENTRIES
        B->>BG: onMessage
        BG->>VM: listSummaries
        VM-->>BG: EntrySummary数组 不含密码
        BG-->>UI: entries
        UI-->>U: 展示站点名 域名 用户名 密码默认隐藏
    end
```

### 4.3 流程三：网页端域名匹配与填充（默认一键 / 可选自动）

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant PG as 网页登录表单
    participant CS as ContentController
    participant B as BrowserAPI 消息
    participant BG as BackgroundController
    participant VM as VaultManager
    participant DM as DomainMatcher
    participant OV as 填充浮层 ShadowDOM

    PG->>CS: 页面加载或表单结构变化
    CS->>CS: detectForms 定位用户名框与密码框
    CS->>B: sendMessage VAULT_STATUS
    B->>BG: onMessage
    BG-->>CS: initialized true unlocked true或false
    alt 未解锁或未初始化
        CS->>OV: 渲染提示 请先解锁保险箱
        OV-->>U: 点击提示 打开popup解锁
    else 已解锁
        CS->>B: sendMessage MATCH_ENTRIES url
        B->>BG: onMessage
        BG->>VM: listSummaries
        VM-->>BG: 条目摘要数组
        loop 每条条目
            BG->>DM: matches entry.domain url settings.domainMatch
            DM-->>BG: true或false
        end
        BG-->>CS: 匹配候选 EntrySummary数组
        opt autoFillEnabled 且候选恰好1条
            CS->>B: sendMessage GET_ENTRY id
            B->>BG: onMessage
            BG->>VM: getEntry id
            BG-->>CS: VaultEntry 含密码
            CS->>PG: 原生setter赋值 派发input和change事件
        else 默认一键点击填充
            CS->>OV: 密码框旁注入锁图标 展示候选浮层
            U->>OV: 点击某条 填充
            OV->>B: sendMessage GET_ENTRY id
            B->>BG: onMessage
            BG->>VM: getEntry id
            BG-->>CS: VaultEntry 含密码
            CS->>PG: 填充username和password 派发input和change
            PG-->>U: 表单已填充 用户点击登录
        end
    end
```

---

## 5. 待明确事项与设计假设

**阻塞编码的问题：无。** Q1–Q9 全部已由主理人拍板，工程师可直接实现。

以下为**非阻塞的既定假设**（工程师按此实现，无需再确认）：

| # | 假设 | 依据 |
|---|------|------|
| A1 | MV3 SW 被回收时保险箱自动锁定（fail-safe），用户重新解锁即可 | 决策要求「密钥不持久化」，优先安全 |
| A2 | popup 打开期间建立 port 保持 SW 存活，避免频繁重解锁 | 工程优化，不改变安全模型 |
| A3 | 自动锁定用 `chrome.alarms`（Firefox 用 `browser.alarms`）实现，最小粒度 1 分钟 | 比 SW `setTimeout` 更可靠 |
| A4 | 导入/导出备份使用**当前主密码**重新派生密钥加密，不引入独立导出密钥 | 简化 v1；P1 范围内 |
| A5 | `exact` 模式 = 比较 eTLD+1（可注册域）；`subdomain` 模式 = eTLD+1 相同 **或** 当前主机是所存域名的子域 | 防钓鱼 + 满足两种可配规则 |
| A6 | 剪贴板 30 秒清除在 popup 生命周期内用 `setTimeout` 实现；popup 关闭后计时失效（P1 已知限制） | 避免为 P1 引入 offscreen document 复杂度 |

---

# Part B：任务分解

## 6. 依赖包列表

### 6.1 `dependencies`（运行时，构建期内联，运行时零请求）

```json
{
  "react": "^18.3.1",
  "react-dom": "^18.3.1",
  "@mui/material": "^5.16.7",
  "@mui/icons-material": "^5.16.7",
  "@emotion/react": "^11.13.0",
  "@emotion/styled": "^11.13.0",
  "tldts": "^6.1.50"
}
```

### 6.2 `devDependencies`

```json
{
  "vite": "^5.4.0",
  "@vitejs/plugin-react": "^4.3.0",
  "typescript": "^5.5.0",
  "tailwindcss": "^3.4.0",
  "postcss": "^8.4.0",
  "autoprefixer": "^10.4.0",
  "vitest": "^2.0.0",
  "jsdom": "^24.0.0",
  "@types/react": "^18.3.0",
  "@types/react-dom": "^18.3.0",
  "@types/chrome": "^0.0.260",
  "@types/firefox-webext-browser": "^120.0.0",
  "eslint": "^8.57.0",
  "@typescript-eslint/parser": "^7.0.0",
  "@typescript-eslint/eslint-plugin": "^7.0.0"
}
```

**版本策略**：全部使用 `^` 插入号范围，`npm install` 后提交 `package-lock.json` 锁定；不引入任何加密/网络/遥测类库；`uuid` 用原生 `crypto.randomUUID()` 替代。

## 7. 任务列表（按依赖顺序，共 5 项）

### T01 — 项目基础设施与构建管线

| 项 | 内容 |
|----|------|
| **任务 ID** | T01 |
| **任务名** | 项目基础设施：依赖、构建配置、多入口、Manifest 生成、UI 骨架 |
| **优先级** | P0 |
| **依赖** | 无 |
| **涉及文件** | `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `tailwind.config.ts`, `postcss.config.js`, `.eslintrc.cjs`, `.gitignore`, `popup.html`, `options.html`, `src/manifest.ts`, `src/ui/index.css`, `src/ui/theme.ts`, `src/ui/popup/main.tsx`, `src/ui/options/main.tsx`, `src/background/index.ts`（脚手架）, `src/content/index.ts`（脚手架） |
| **实现要点** | ① `npm scripts`: `dev`, `build:chrome`, `build:firefox`, `test`, `lint`；② Vite 4 入口，background/content 输出 IIFE；③ `src/manifest.ts` 按 target 生成两版 manifest（见 1.4 差异表），`host_permissions` 留空；④ Tailwind `preflight:false` + MUI `CssBaseline`；⑤ ESLint 禁 `fetch`/`eval`。 |
| **验收要点** | `npm run build:chrome` 与 `npm run build:firefox` 均成功；`dist/chrome/manifest.json` 为 MV3 + `service_worker`，`dist/firefox/manifest.json` 含 `browser_specific_settings.gecko` + `background.scripts`；两包均无 `host_permissions`；popup/options HTML 可加载 JS 无报错。 |

### T02 — 核心安全基座（类型 / 加密 / 存储 / 工具）

| 项 | 内容 |
|----|------|
| **任务 ID** | T02 |
| **任务名** | 核心层：类型定义、兼容层、Web Crypto 加密、VaultManager、域名匹配、密码生成、消息协议 |
| **优先级** | P0 |
| **依赖** | T01 |
| **涉及文件** | `src/core/types.ts`, `src/core/constants.ts`, `src/core/browser.ts`, `src/core/crypto.ts`, `src/core/domain.ts`, `src/core/passwordGenerator.ts`, `src/core/vault.ts`, `src/core/messages.ts`, `src/core/clipboard.ts`, `src/core/logger.ts`, `tests/__mocks__/browser.ts`, `tests/crypto.test.ts`, `tests/domain.test.ts`, `tests/passwordGenerator.test.ts`, `tests/vault.test.ts` |
| **实现要点** | ① 严格按 3.2/3.5 定义类型与加密格式；② `BrowserAPI` Promise 化全部浏览器调用，全项目唯一入口；③ `VaultManager.lock()` 必须把 `sessionKey`/`cache` 置空；④ 密码生成默认 16 位、四类字符全覆盖、熵 ≥80bit；⑤ 域名匹配按 A5。 |
| **验收要点** | `npm test` 全绿：KDF 600k 派生确定性、加解密往返、篡改密文必失败、错误密码抛 `INVALID_PASSWORD`、`lock()` 后 `isUnlocked()===false`、exact 模式 `evil-example.com` 不匹配 `example.com`、16 位密码熵 ≥80bit；grep 确认核心层无 `chrome.*`/`browser.*` 直接调用。 |

### T03 — Background 与内容脚本（消息路由 / 自动锁定 / 填充浮层）

| 项 | 内容 |
|----|------|
| **任务 ID** | T03 |
| **任务名** | 后台控制器、自动锁定、内容脚本表单识别与 Shadow DOM 填充浮层 |
| **优先级** | P0 |
| **依赖** | T02 |
| **涉及文件** | `src/background/index.ts`, `src/content/index.ts`, `src/content/overlay.ts`, `src/content/styles.ts` |
| **实现要点** | ① background 注册 `onMessage`，按 3.4 协议路由并统一返回 `MessageResponse`；② 每条合法消息调用 `resetAutoLock()`，`alarms` 超时执行 `vault.lock()`；③ 内容脚本识别 `input[type=password]` 与邻近用户名框（`autocomplete`/`name` 启发式）；④ 浮层用 Shadow DOM 隔离样式，锚定密码框，不遮挡输入；⑤ 填充用原生 setter + `dispatchEvent(input/change)` 兼容 React/Vue；⑥ 默认一键填充，仅 `autoFillEnabled && 单候选` 时自动填。 |
| **验收要点** | 在测试页标准登录表单上，一键填充成功率 ≥90%；非目标站点误填率 0；锁定后浮层显示「请先解锁」；5 分钟（可配 1/15/30）无操作自动锁定；浮层样式不受宿主页 CSS 影响；SW 终止后重开 popup 显示解锁页。 |

### T04 — Popup 与设置页 UI（React + MUI + Tailwind）

| 项 | 内容 |
|----|------|
| **任务 ID** | T04 |
| **任务名** | Popup SPA 与设置页：解锁、列表、编辑、生成器、设置、通用组件与 Hooks |
| **优先级** | P0（生成器/设置页 P0 主体，导入导出与强度条为 P1） |
| **依赖** | T02（可与 T03 并行） |
| **涉及文件** | `src/ui/popup/main.tsx`, `src/ui/options/main.tsx`, `src/ui/PopupApp.tsx`, `src/ui/OptionsApp.tsx`, `src/ui/hooks/useVault.ts`, `src/ui/hooks/useSettings.ts`, `src/ui/components/UnlockView.tsx`, `src/ui/components/EntryList.tsx`, `src/ui/components/EntryEditor.tsx`, `src/ui/components/GeneratorPanel.tsx`, `src/ui/components/SettingsView.tsx`, `src/ui/components/StrengthMeter.tsx`, `src/ui/components/ConfirmDialog.tsx` |
| **实现要点** | ① 顶层 `view` 状态机切换视图，未解锁强制 UnlockView；② 所有 vault 操作经 `useVault` 走消息协议，UI 不直接碰存储/加密；③ 密码默认 `type=password`，眼睛显隐；④ 列表仅拿 EntrySummary，详情按需 `GET_ENTRY`；⑤ 设置页展示 KDF 参数、自动锁定、匹配规则、改主密码、导入导出入口；⑥ 全中文文案，零知识警示。 |
| **验收要点** | 首次进入显示「设置主密码」，之后显示「解锁」；错误密码明确提示；列表支持搜索/排序、复制/编辑/删除；生成器可调长度 8–64、默认 16、显示熵值、一键回填保存；popup 从打开到完成填充 ≤3 秒；未解锁时无任何明文凭据可见。 |

### T05 — P1 补齐、跨浏览器集成与验证

| 项 | 内容 |
|----|------|
| **任务 ID** | T05 |
| **任务名** | 备份导入导出、剪贴板清理、双浏览器 Manifest 适配与集成回归 |
| **优先级** | P1 |
| **依赖** | T03, T04 |
| **涉及文件** | `src/ui/components/SettingsView.tsx`, `src/background/index.ts`, `src/core/clipboard.ts`, `src/manifest.ts`, `vite.config.ts`, `tests/integration.test.ts`, `README.md`（构建与加载说明，非文档型交付外的内容） |
| **实现要点** | ① 导出：用当前 key + 新 IV 重加密为 `BackupFile` JSON 下载；导入：校验 `format/version`、用输入密码按备份 kdf 派生解密、完整性失败给提示；② 复制密码后 30 秒清剪贴板；③ Chrome 与 Firefox 双包在真实浏览器加载验证 API 兼容层；④ 集成测试覆盖 setup→unlock→CRUD→lock 全链路。 |
| **验收要点** | `npm test` 全绿含 `integration.test.ts`；`build:chrome` 产物可加载进 Chrome/Edge，`build:firefox` 产物可加载进 Firefox，P0 行为一致；导出备份可成功导回且条目数一致；错误备份文件有明确提示；**抓包与源码 grep 均证实零网络请求**；`lock()` 后无明文残留于存储。 |

## 8. 共享知识（跨文件约定）

| 类别 | 约定 |
|------|------|
| **命名规范** | 目录/普通文件 `kebab-case`；React 组件文件 `PascalCase.tsx`；类型/类 `PascalCase`，函数/变量 `camelCase`，常量 `UPPER_SNAKE_CASE`；消息 `type` 与错误码均 `UPPER_SNAKE_CASE`（无前缀）；导入别名 `@/*` → `src/*`。 |
| **消息字段** | 所有请求必须有 `type`，可选 `payload`/`requestId`；所有响应必须 `{ok, data?, errorCode?}`；UI 只通过 `useVault`/`BrowserAPI.sendMessage` 发消息，不直接 import `VaultManager`。 |
| **存储 Key** | 仅 `pv.meta` / `pv.data` / `pv.settings` 三个键；禁止写入其它键；禁止把 `CryptoKey`、主密码、明文 `VaultData` 写入任何存储。 |
| **加密格式** | payload 固定 `{v:1, alg:'AES-256-GCM', iv, authTag, ct}`；base64 标准带 padding；IV 12B、tag 16B；解密前校验 `v`/`alg`；KDF 固定 PBKDF2-SHA256/600000/256bit/16B 盐。 |
| **兼容层** | 全项目**唯一**允许访问 `chrome.*`/`browser.*` 的文件是 `src/core/browser.ts`；其它文件统一 `import { BrowserAPI } from '@/core/browser'`；background/content 打包为 IIFE，popup/options 为 ES Module。 |
| **安全红线** | 源码禁止 `fetch`/`XMLHttpRequest`/`WebSocket`/`sendBeacon`/`eval`/`new Function`/远程字体与图片；manifest 不声明 `host_permissions`；日志禁止输出密码/密钥/明文条目（`logger.ts` 生产关闭）。 |
| **内存清零** | `lock()` 与自动锁定必须执行 `sessionKey=null` 且 `cache=null`；`CHANGE_MASTER_PASSWORD` 后旧 key 立即清零。 |
| **UI 样式** | Tailwind `preflight:false`，MUI `CssBaseline` 负责 reset；主题 token 集中在 `src/ui/theme.ts`；popup 固定宽度 360px；浮层样式写在 `src/content/styles.ts` 字符串内并挂 Shadow DOM。 |
| **时间格式** | 所有时间戳 ISO 8601 UTC 字符串（`new Date().toISOString()`）。 |
| **测试** | Vitest + jsdom；浏览器 API 统一用 `tests/__mocks__/browser.ts` 的内存 mock；核心逻辑测试不依赖真实扩展环境。 |

## 9. 任务依赖图

```mermaid
graph LR
    T01["T01 基础设施<br/>配置/构建/Manifest/UI骨架"]
    T02["T02 核心安全基座<br/>类型/加密/VaultManager/协议"]
    T03["T03 Background+内容脚本<br/>消息路由/自动锁定/填充"]
    T04["T04 Popup+设置 UI<br/>解锁/列表/编辑/生成器/设置"]
    T05["T05 P1补齐+集成验证<br/>备份/剪贴板/双浏览器回归"]

    T01 --> T02
    T02 --> T03
    T02 --> T04
    T03 --> T05
    T04 --> T05

    style T01 fill:#e3f2fd,stroke:#1565c0
    style T02 fill:#fff4e6,stroke:#e65100
    style T03 fill:#fce4ec,stroke:#c2185b
    style T04 fill:#f3e5f5,stroke:#7b1fa2
    style T05 fill:#e8f5e9,stroke:#2e7d32
```

> 说明：T03 与 T04 均只依赖 T02，可并行开发；T05 等待两者完成后集成。
