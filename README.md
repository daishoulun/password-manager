# 本地密码保险箱（浏览器插件 v1）

完全离线、主密码加密的本地凭据管理器。Chrome/Edge（MV3）与 Firefox（MV3）共用一个代码库，运行时零网络请求。

## 开发与验证

```bash
npm install
npm run build:chrome     # 产物：dist/chrome/
npm run build:firefox    # 产物：dist/firefox/
npm test                 # 核心 + 集成测试
npm run lint             # 静态检查（禁 fetch / eval 等）
```

## 浏览器加载

- Chrome / Edge：地址栏打开 `chrome://extensions`，开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `dist/chrome/`。
- Firefox：地址栏打开 `about:debugging#/runtime/this-firefox` →「临时载入附加组件」→ 选择 `dist/firefox/manifest.json`。

## 安全说明

- 加密：PBKDF2-SHA256（600000 次迭代、16 字节随机盐）派生 AES-256-GCM 密钥；载荷 `{v:1,alg,iv,authTag,ct}`。
- 存储：仅 `pv.meta`、`pv.data`、`pv.settings` 三个本地键；主密码、派生密钥与明文数据绝不落盘。
- 唯一加解密执行点是后台 `VaultManager`；锁定或 Service Worker 被回收即清零内存密钥（fail-safe 自动锁定）。
- 默认一键点击填充；如需自动填充，请在设置中开启，且仅在唯一候选时执行。
- 剪贴板复制密码后按设置（默认 30 秒）清空；popup 关闭后计时失效是 v1 已知限制。
- 主密码遗忘后无法恢复，请定期导出加密备份并离线妥善保存。
