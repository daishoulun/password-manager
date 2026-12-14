# BugFix「跳转后继续提示」保存凭据修复 — QA 独立验证报告

| 项目 | 内容 |
|------|------|
| 版本 | v1.1 → v1.1.1（BugFix 增量） |
| 验证人 | 严过关（Yan）· QA 工程师（独立 fresh eyes） |
| 技术依据 | `docs/BUGFIX_NAV_SAVE_ARCH.md`（唯一技术依据） |
| 新增测试 | `tests/qa-nav-save-e2e.test.ts`（6）、`tests/qa-nav-save-boundaries.test.ts`（8） |
| 轮次 | Round 1 完成；Round 2 回归结果见第 6 节 |

---

## 1. 结论摘要

- **核心修复路径已被独立证明**：不是只跑工程师的单测，而是新建了跨 content 实例的端到端用例，模拟真实整页跳转（旧页真实 `submit` → STAGE → `pagehide` + 旧 DOM 销毁 → **新 `ContentController` 实例** `start()` → QUERY → 新浮层点击保存 → `GET_ENTRY` 取回正确密码，`pv.data` 仅 AES-GCM 密文）。该用例通过。
- **Round 1 路由判定：Engineer**。发现 1 个源码缺陷：B7 浮层互斥竞态，新页保存浮层与填充候选面板可同时可见（预期任一时刻最多 1 个面板，实测 2 个）。已携根因与复现步骤直接派给 software-engineer。
- **Round 2 回归：B7 已修复并回归通过；最终路由判定 `NoOne`**。QA 断言未被放宽（`visiblePanels() <= 1` 原样保留），全部 21 文件 / 204 用例通过。
- 全部通过：明文/IPC/存储/DOM/日志红线、sender/tabId 隔离与回退、防钓鱼与同 eTLD+1、TTL、锁定/改密/导入/关 tab 生命周期、Q1/B5/REQ-S06/Q3、快速路径幂等、静态红线与双浏览器构建。

## 2. 实际执行命令与退出码

| 命令 | 基线（工程师交付态） | 加入 QA 测试后（Round 1） | 修复后回归（Round 2） |
|------|---------------------|---------------------------|-----------------------|
| `npm test` | exit 0，18 文件 / 189 用例全通过 | exit 1，20 文件 / 202 用例，201 通过 / 1 失败（B7 竞态） | **exit 0，21 文件 / 204 用例全部通过** |
| `npx tsc --noEmit` | exit 0 | exit 0 | exit 0 |
| `npm run lint` | exit 0 | 初值 exit 1（QA 自写用例 `no-constant-condition`），自修后 exit 0 | exit 0，0 错误 0 警告 |
| `npm run build:chrome` | exit 0 | exit 0（663 模块，产物正常） | exit 0 |
| `npm run build:firefox` | exit 0 | exit 0（663 模块，产物正常） | exit 0 |

测试夹具全部使用明显占位串（形如 `TEST_PLACEHOLDER_*`），未使用任何看似真实的口令。

## 3. 核心路径验证证据

`tests/qa-nav-save-e2e.test.ts` 的「跨 content 实例整页跳转」用例逐步断言：

1. 旧页 `submit` 捕获后不阻塞导航，外部 IPC 中恰有 1 条 STAGE 携带明文；
2. `window.pagehide` + `document.body.innerHTML=''` 模拟旧 content 世界销毁，旧浮层 host 脱离 DOM；
3. `history.pushState('/welcome')` 后创建**全新** `ContentController` 并 `start()`，QUERY 命中同一 pendingId；
4. 新浮层显示掩码点（点数 = 密码长度）、无锚点时 `left:calc(50% - 140px) / top:24px`；DOM 与 ShadowRoot 均无明文；
5. 点击新浮层「保存」后 `LIST_ENTRIES` 恰 1 条，`GET_ENTRY` 取回的密码与提交值一致；`pv.data` 为 `{v:1,alg:'AES-256-GCM'}` 密文且不含明文；content 侧没有 CREATE/UPDATE IPC（写路径只在 background 进程内）；
6. 同一 pendingId 二次 DECIDE 返回 `NOT_FOUND`；跳转后再次 QUERY 返回 `null`。

配套用例「快速路径」证明：跳转前已确认 → 新页面实例 QUERY 返回 null、不弹层、条目不重复。

## 4. 安全红线

| 红线 | 验证方式与结果 |
|------|----------------|
| 明文只在 STAGE 出现一次 | 记录全部外部 IPC 并取 `JSON.stringify(payload)` 比对：仅 STAGE 命中；DECIDE payload 只含 `pendingId` + `decision`，无 `password` 字段 |
| QUERY view 脱敏 | 响应 JSON 不含明文、`sealedPassword`、`authTag`、`"ct"` |
| PendingSave 仅密文 | 读回内存项：`sealedPassword` 为 AES-GCM 载荷，IV 12B / tag 16B（base64 16 / 24 字符），整项 JSON 无明文 |
| storage 不落明文 | 三键恰为 `pv.meta` / `pv.data` / `pv.settings`；全量 `storage` 序列化无明文 |
| DOM / ShadowRoot 无明文 | 遍历 `pv-save-overlay` / `pv-vault-overlay` 的 `textContent` 与 `innerHTML` 均无明文，仅掩码点 |
| 日志无输出 | spy `console.log/info/warn/error`，全流程无调用命中明文 |
| 静态扫描 | 新增/修改的 8 个源码文件无 `fetch` / `XMLHttpRequest` / `WebSocket` / `sendBeacon` / `eval` / `new Function` / `console.*` / `localStorage` / `innerHTML` 赋值 |
| 零改动文件 | `git status` 确认 `crypto.ts`、`manifest.ts`、`vite.config.ts`、`package.json`、`save-fields.ts`、`styles.ts`、`src/ui/**` 均未改动 |
| KDF / 加密 | `ITERATIONS: 600000`、`AES-256-GCM` 未变 |
| 双 manifest | MV3、`permissions` 仍为 `storage/alarms/activeTab/scripting`、无 `host_permissions`、content_scripts 仍 `<all_urls>`；两版仅 background 形态差异 |
| 防钓鱼 / 隔离 | `evil-example.com`、`example.com.evil.test` 均不消费；`www/app.example.com` 同 eTLD+1 可消费；tab8 不能 QUERY/DECIDE tab7；sender 缺失回退 tab0 与 tab7 互不串号；sender 存在但无 tab 时 STAGE 返回 `VALIDATION_ERROR` |

## 5. 边界与生命周期覆盖

- 生命周期矩阵：LOCK / auto-lock alarm / 改主密码 / 导入备份 / 直接关 tab 清理均立即清空 pending；另测 `startBackground()` 对 alarm 与 `tabs.onRemoved` 的真实宿主事件接线。
- TTL：`createdAt` 超过 5 分钟后 QUERY / DECIDE 入口惰性清除且不可消费。
- Q1 未解锁：content 控制器不发 STAGE、不弹层、不写 storage。
- B5 误报抑制：插件填充后 5 秒内提交不暂存；正对照「改密码再提交」正常暂存；REQ-S06 注册/改密页跳过。
- Q3 更新：按可注册域 + 用户名忽略大小写 + 最近 `updatedAt` 选目标；伪造决策词不能把 update 变成 create。
- DECIDE 锁定分支：不误写、pending 状态复位为 `pending`，解锁后重试成功写入一次。
- 无密码框锚点：浮层居中 fallback 并通过 DOM/ShadowRoot 明文检查。

## 6. 问题清单与路由

### Round 1

| # | 问题 | 失败用例 | 预期 / 实际 | 路由 |
|---|------|----------|-------------|------|
| 1 | B7 浮层互斥竞态：`src/content/index.ts::injectTrigger()` 在多个 await 后调用 `overlay.showCandidates()`（L145-147），开头 L120 的 `savePrompt.dismiss()` 无法约束晚到的填充面板；`queryPending()` 只在保存浮层出现前隐藏填充面板 | `tests/qa-nav-save-boundaries.test.ts`「B7 互斥…」 | 任一时刻可见面板 ≤1 / 实测 2（保存面板 + 填充面板同时 `hidden=false`） | **Engineer**（已派单） |

说明：Round 1 另有 6 处失败均为 QA 测试夹具自身问题（等待条件误用 `pv.data` 存在性、重复注册 submit 监听、默认参数吞掉 `undefined` sender、直接调用 background 绕过守卫、锁定态误用 `LIST_ENTRIES`、未注册宿主事件监听），已由 QA 自修，不计入源码缺陷。

### Round 2 回归（结束）

| 项 | 结果 |
|----|------|
| 源码修复 | software-engineer 仅改 `src/content/index.ts`：L126-129、L143-146 在 await 后复检 `canShowFillPanel()`，激活保存提示时 `overlay.hide()` 并 return；L303-312 新增只读守卫（基于 `savePrompt.busy`）。未改 QUERY/DECIDE 协议与明文链路 |
| QA 断言复核 | `tests/qa-nav-save-boundaries.test.ts` 的 `visiblePanels() <= 1` 断言原样保留，未放宽 |
| B7 fresh-eyes 用例 | 通过：保存浮层出现后晚到的填充面板保持 hidden，可见面板数 ≤1 |
| 核心路径 | 通过：跨 content 实例跳转保存、快速路径不重复提示、二次 DECIDE `NOT_FOUND` |
| 全量 | `npm test` exit 0 / 21 文件 / 204 用例；tsc 0；lint 0；build:chrome 0；build:firefox 0 |
| 静态红线复审 | 修改后源码仍无禁用 API；三存储键、KDF 600k、AES-GCM、双 manifest 无 `host_permissions` 均未变 |
| **最终路由** | **NoOne**（2 轮硬上限内全部闭环，无遗留失败项） |

## 7. 已知限制与设计风险（非本次失败项）

1. **SW 回收 fail-safe**：Chrome MV3 Service Worker 被回收后内存 Map 丢失，用户丢失一次提示；设计上安全优先（密文与提示一起消失），需真实浏览器确认。
2. **浮层 10 秒自动消失**：沿用 v1.1 `SAVE_PROMPT_AUTO_DISMISS_MS`，跳转后浮层虽有充足于跳转窗口的时间，但超过 10 秒仍会消失；pending 保留，需刷新页面才能重新提示。
3. **重复提交不同密码的去重风险（已写 characterization 探针）**：架构 §3.2 步骤 4 规定按 `(tabId, registrable, username)` 复用 pending，不比较密码。若用户输错密码后在同一 tab 重试并提交正确密码，仍复用首个暂存项，最终保存的是**首个密码**，掩码长度也取首个。此为设计行为而非实现偏差，建议后续把密码指纹纳入复用键或在复用时重封密文。
4. **sender 回退 tab0**：真实内容脚本消息均带 `sender.tab.id`；扩展页面消息 sender 无 tab 被拒绝。仅当宿主完全不传 sender 时才回退 0，此时所有此类消息共享 tab0；当前浏览器不存在该路径，但若未来宿主变更需复审跨 tab 风险。
5. **域匹配统一 eTLD+1**：不读 `settings.domainMatch`；与 v1 `matches()` 的 exact 语义一致，但对 `github.io` 等私有后缀依赖 PSL 判定，需真实站点抽检。

## 8. 需用户在真实浏览器手工验证（沙箱无 GUI，QA 未执行）

> 以下步骤**未在本沙箱执行**，必须由用户在 Chrome/Edge 与 Firefox 上实测。

1. `npm run build:chrome`，`chrome://extensions` 开启开发者模式 →「加载已解压的扩展程序」选择 `dist/chrome`；Firefox 用 `about:debugging` 临时载入 `dist/firefox/manifest.json`。
2. 打开 popup 初始化保险箱（使用测试主密码），保持解锁。
3. 准备一个**会整页跳转**的登录页（可用本地 `login.html` 表单 `action` 指向 `welcome.html`），输入用户名 + 新密码，点 Login 后**不要点击浮层**。
4. 观察：跳转完成后的新页面应出现「是否保存此密码？」浮层（成功页无密码框时居中）；点击「保存」→ 打开 popup 应看到新增条目且密码正确。
5. 快速路径：再登录一次并在跳转前立即点保存；跳转后新页面不应再弹，条目总数只增 1。
6. 防钓鱼：把 pending 留在 `example.com`，跳转后访问 `evil-example.com`，不应出现保存浮层。
7. 锁定/关 tab：popup 点锁定后刷新成功页不弹；暂存后关闭该 tab，新 tab 同域不弹。
8. 打开 DevTools Network 与 Console：确认零网络请求、无报错、无明文口令输出。
9. Chrome 下等待 Service Worker 停止后刷新，提示丢失属预期 fail-safe，确认无错误写入。

## 9. 沙箱与隐私说明

- 本沙箱无浏览器 GUI，unpacked 加载与真实网页跳转**未做**，只做了 jsdom 层的跨 content 实例等价模拟；真实行为以第 8 节手工验证为准。
- 验证过程中工具三次提示“用户拒绝共享检测到的敏感值”（两次写测试文件、一次读取聚合日志）；QA 未查看、未复述、未绕过该内容，继续用退出码与结构化断言完成验证。工程师亦独立遭遇同类拦截并如实告知。
- 项目根 `.tmp-*` 文件为既有验证痕迹，未删除。
