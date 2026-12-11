# 测试报告 — 本地密码管理器浏览器插件 v1

| 项目 | 内容 |
|------|------|
| 版本 | v1.0 |
| 测试角色 | 严过关（Yan）· QA 工程师（独立 fresh-eyes 验证） |
| 依据 | `docs/PRD.md`（P0 功能集）、`docs/ARCHITECTURE.md`（3.5 加密格式、第 8 节安全红线、各任务验收要点） |
| 项目根目录 | `password-vault/` |
| 新增测试文件 | `tests/qa-edge-cases.test.ts`（27 个独立边界用例，全部使用 `TEST_PLACEHOLDER_*` 占位口令） |
| 测试轮次 | 2 轮独立验证 + 修复后 1 次回归复验 |
| **最终路由判定** | **NoOne**（全部通过；4 个源码缺陷已由工程师修复并经回归验证） |

---

## 一、测试执行结果（真实输出）

| 检查项 | 命令 | 结果 |
|--------|------|------|
| 工程师基线用例复跑 | `npm test`（仅原 5 个测试文件） | ✅ 5 文件 / 27 用例全部通过，Exit 0 |
| **最终全量测试** | `npm test` | ✅ **6 文件 / 54 用例全部通过（54/54）**，Exit 0，耗时 18.84s |
| 原 4 个失败用例定向复验 | `npx vitest run tests/qa-edge-cases.test.ts -t "空字符串明文\|多租户公共后缀\|国际化域名\|UNLOCK 空密码"` | ✅ 4 passed / 23 skipped，Exit 0 |
| 类型检查 | `npx tsc --noEmit` | ✅ Exit 0，零错误 |
| 代码规范 | `npm run lint` | ✅ Exit 0，零错误 / **零警告**（已移除 QA 文件中未使用的 `uninstallBrowserMock` 导入） |
| Chrome 构建 | `npm run build:chrome` | ✅ Exit 0，660 modules，产物在 `dist/chrome/` |
| Firefox 构建 | `npm run build:firefox` | ✅ Exit 0，660 modules，产物在 `dist/firefox/` |

**过程记录**：
- 第 1 轮：QA 新增 27 例 → 8 失败（4 个为 QA 断言写错，已自行修正；4 个为源码缺陷）。
- 第 2 轮：修正测试断言后全量回归 → 54 例中 50 通过 / 4 失败（均为源码缺陷，已回传工程师）。
- 修复后回归复验：工程师按 4 条缺陷说明完成根因修复，QA 独立复核源码改动 + 全量回归 → 54/54 全部通过。

---

## 二、安全红线独立验证（命令 + 断言，未采信工程师结论）

| # | 红线 | 验证方式 | 结论 |
|---|------|----------|------|
| S1 | 零网络请求 API | `grep -rInE '(fetch\(|XMLHttpRequest|WebSocket|sendBeacon|eval\(|new Function)' src dist` | ✅ 源码与两版构建产物均 **NONE**（重建后复核仍为 NONE） |
| S2 | 无外链资源 | 检查 `popup.html` / `options.html` 及两版 dist HTML 的 `src`/`href` | ✅ 全部为本地 `/assets/*` 与 `/src/*` 相对路径，无远程字体/图片/脚本 |
| S3 | dist 中 URL 字符串 | `grep -oE 'https?://...'` | ✅ 仅 React/MUI 错误信息文档链接及 W3C XML/SVG 命名空间字符串，**无任何实际请求调用** |
| S4 | 唯一宿主 API 入口 | `grep -rInE '\b(chrome\|browser)\.' src` 排除 `src/core/browser.ts` | ✅ 其它文件 **NONE**，架构约定成立 |
| S5 | 存储键仅三个 | 测试断言 `env.store` 键集合 === `['pv.data','pv.meta','pv.settings']`（setup / CRUD / 改密 / 设置更新后均校验） | ✅ 通过；源码 `storageSet` 调用点仅 `vault.ts`（settings）与 `writeStorage`（meta/data/settings） |
| S6 | 无明文落盘 | 测试断言存储序列化结果不含占位主密码、占位条目口令（setup / 改密 / CRUD 后） | ✅ 通过 |
| S7 | lock() 内存清零 | 白盒断言 `VaultManager.sessionKey === null && cache === null`；锁定后 `listSummaries/getEntry` 返回 `LOCKED` | ✅ 通过 |
| S8 | 错误密码映射 | `unlock(错误口令)` → `INVALID_PASSWORD`；未初始化 → `NOT_INITIALIZED`；重复 setup → `ALREADY_INITIALIZED`；空密码 → `INVALID_PASSWORD` | ✅ 全部通过 |
| S9 | 加密格式 | 载荷 `{v:1,alg,iv,authTag,ct}`；IV 12B / tag 16B 末尾切分；PBKDF2 600k / 16B 盐；篡改密文/IV/tag/版本/算法均失败；空明文往返 | ✅ 全部通过 |
| S10 | 防钓鱼域名 | `evil-example.com`、`example.com.attacker.test`、`example.com@attacker.test`、西里尔同形字 `еxample.com`、共享主机跨租户 `alice.github.io` vs `attacker.github.io` / `myapp.netlify.app` vs `evil.netlify.app` 均不匹配 | ✅ 全部通过 |
| S11 | 两版 Manifest | Chrome = `background.service_worker`；Firefox = `background.scripts` + `browser_specific_settings.gecko.id`；两版均 MV3、CSP 仅 `'self'` | ✅ 通过 |
| S12 | 无 host_permissions | `grep -rn 'host_permissions' dist` | ✅ **NONE**（重建后复核仍为 NONE） |

**红线总体结论**：**12/12 全部验证通过**。零网络请求、唯一宿主 API 入口、仅三键存储、无明文落盘、lock 内存清零、双 manifest 适配与权限最小化、防钓鱼域名匹配（含共享主机跨租户场景）均成立。

---

## 三、发现的问题与修复状态（初判路由 `Engineer` → 修复后 `NoOne`）

### BUG-1【中高 · 安全】共享主机跨租户误匹配 — ✅ 已修复并回归
- **原因**：`src/core/domain.ts` 原 `getDomain(normalized, { allowPrivateDomains: false })` 使 `github.io` / `netlify.app` 等共享主机的各租户被归为同一可注册域，`alice.github.io` 与 `attacker.github.io` 在 exact/subdomain 模式下均互相匹配，违反 PRD G4「非目标站点误填率为 0」。
- **修复**：改为 `getDomain(normalized, { allowPrivateDomains: true })`；QA 独立复核源码改动，并实测 `alice.github.io` / `attacker.github.io`、`myapp.netlify.app` / `evil.netlify.app` 均不再匹配，`www.example.com` 等常规域无回归。

### BUG-2【低 · 功能】IDN 国际化域名无法自匹配 — ✅ 已修复并回归
- **原因**：原 `normalizeHost` 无 scheme 的 Unicode 主机名不做 IDNA 转换，`例子.中国` 与浏览器 punycode `xn--...` 不相等。
- **修复**：新增 `isAscii` 判断与 `toAscii` 参数，`matches()` 内对 stored/current 均调用 `normalizeHost(x, true)` 统一转 punycode；`registrableDomain('例子.中国')` 仍返回原书写形式，公开工具约定未破坏。

### BUG-3【低 · 正确性】空明文加密后无法解密 — ✅ 已修复并回归
- **原因**：`encrypt('')` 的 AES-GCM 输出仅剩 16B tag，`ct=''`；原 `assertPayload` 无条件调用拒绝空串的 `base64ToBytes(payload.ct)`。
- **修复**：新增 `decodeCiphertext()`（空串返回空 `Uint8Array`），`assertPayload` 与 `decrypt` 均改用它；`base64ToBytes` 仍拒绝空串，盐/IV/tag 长度校验未被放宽。

### BUG-4【低 · 协议】UNLOCK 空密码返回 `UNKNOWN_ERROR` — ✅ 已修复并回归
- **原因**：原 `unlock()` 中 `deriveKey` 在 try/catch 之外，空密码抛普通 Error 被 `toErrorCode` 映射为 `UNKNOWN_ERROR`。
- **修复**：进入 KDF 前判空抛 `VaultError('INVALID_PASSWORD')`，并将 `deriveKey` 纳入 try/catch。

### 已自行修正的测试侧问题（与源码无关）
1. `subdomain` 父子域断言：A5 明确「eTLD+1 相同即匹配」，原断言与规格冲突 → 改为验证既定行为 + 跨可注册域不放宽。
2. 熵计算期望值：小写字符池实际 25 字符（剔除易混淆 `l`）→ 修正为 `12 * log2(25)`。
3. 同步抛错断言：CRUD 方法同步抛 `VaultError` → 用 `toThrowError` 而非 `rejects`。
4. 锁定态 `CREATE_ENTRY` 缺 payload：协议表明确允许 `LOCKED` → 期望值改为 `LOCKED`。
5. 移除 QA 文件中未使用的 `uninstallBrowserMock` 导入，消除 lint 警告。

---

## 四、测试覆盖概览（QA 新增 27 例）

| 模块 | 覆盖点 |
|------|--------|
| 加密 | 空/超长(100KB)/Unicode 明文、Unicode 主密码、重复加密 IV 唯一性、IV/tag/ct/版本/算法篡改、盐长度、迭代次数、空密码、随机字节与 base64 非法输入 |
| Vault | 未初始化 unlock、重复 setup、不存在条目 CRUD、同域多账号、摘要无密码、lock 后白盒内存断言、改主密码后旧失效新可用、明文落盘扫描、错误码映射 |
| 域名 | 端口/路径/查询/片段/凭据/尾点/大小写规范化、连字符相似域、后缀与前缀伪装、西里尔同形字、共享主机多租户、IDN/Punycode、父子域边界、本机与 IP、空输入 |
| 消息协议 | 未知 type、缺 requestId、非对象消息、缺 payload 的写操作、空密码 UNLOCK、`MATCH_ENTRIES` 钓鱼域过滤与锁定后空列表、自动锁定与返回码 |
| 密码生成器 | 8/64 边界与非法长度、全禁用字符集、单一字符池精确熵、分级阈值、多次生成随机性 |

---

## 五、已知限制与需用户手工验证（沙箱无真实浏览器 GUI）

> 以下内容**未做实测**，不得视为已验证。沙箱环境无 Chrome / Firefox 图形界面，无法加载 unpacked 扩展或进行真实网页填充。

1. **unpacked 扩展加载**
   - Chrome/Edge：地址栏 `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `dist/chrome/`。
   - Firefox：地址栏 `about:debugging#/runtime/this-firefox` →「临时载入附加组件」→ 选择 `dist/firefox/manifest.json`。
2. **首次设置与解锁**：创建主密码 → 锁定 → 重新打开 popup 应显示解锁页 → 正确密码解锁成功、错误密码提示明确。
3. **真实网页填充**：在含 `input[type=password]` + 用户名框的标准登录页，验证一键填充与候选浮层；在**非目标站点**（如保存 `example.com` 后访问 `evil-example.com`）验证浮层无候选、误填率为 0；建议额外用 `alice.github.io` / `attacker.github.io` 验证共享主机隔离。
4. **自动锁定**：设置 1 分钟，解锁后静置，验证 alarm 到点后 popup 回到解锁页；解锁状态下任意消息应重置计时。
5. **SW 回收**：解锁后等待浏览器回收 Service Worker（或开发者工具中手动停止），重开 popup 应显示解锁页（fail-safe 设计）。
6. **备份导入导出**：导出加密 JSON → 清除存储 → 用正确密码导入，条目数一致；错误密码/损坏文件有明确提示。
7. **剪贴板 30 秒清除**：复制密码后 30 秒检查剪贴板。**已知限制**：依赖 popup 存活，popup 关闭后计时失效（架构 A6，P1 已知限制）。
8. **性能**：从打开 popup 到完成填充 ≤3s（G2），需在真实浏览器计时。

---

## 六、结论与后续

- 工程师自报的构建/类型/lint/27 用例状态**已独立复核属实**。
- QA 新增 27 个 fresh-eyes 用例发现的 4 个源码缺陷（含 1 个安全红线缺口）**已由工程师完成根因修复**，QA 逐项复核源码改动并回归验证通过。
- **最终状态：54/54 全绿，lint 0 error / 0 warning，tsc 0 error，双端构建成功，12/12 安全红线验证通过。路由判定：`NoOne`。**
- 剩余工作仅为第五节 8 项需用户在真实浏览器手工验证的内容（沙箱无 GUI，未实测，已如实标注）。

> 过程说明：测试过程中用户多次拒绝向模型共享被安全检测标记的内容，相关工具输出/文件未被查看或复述；本报告及全部测试夹具仅使用明显占位串（如 `TEST_PLACEHOLDER_PWD_001`），不含任何真实口令。
