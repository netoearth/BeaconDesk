# BeaconDesk · 灯塔情报台

单用户优先的个人情报搜集与 AI 资讯分析工作台，支持 Web 自托管与跨平台桌面客户端（Windows / macOS / Linux）。

## 功能特性

- **多源聚合**：RSS/Atom/JSON Feed、新闻站（自动探测站内 RSS + HTML 回退抽取）、YouTube、Telegram、Email IMAP、Feedly、X 与 OPML 导入导出。
- **三层去重与 8 因子排序**：规范化 URL + 内容 SHA-256 + 64-bit SimHash 聚类，结合时效性、主题匹配、信源质量、MMR 多样性与反馈学习。
- **自定义 AI 大模型**：支持 DeepSeek、通义千问、Kimi、智谱 GLM、硅基流动、OpenAI、Google Gemini、Ollama 本地及任意 OpenAI 兼容接口（服务端 AES-256-GCM 加密存储密钥）。
- **每日简报与知识库问答**：后台 60 秒调度器自动同步并生成简报，支持 Webhook（飞书/钉钉/企业微信）/ Telegram Bot 推送与混合检索 RAG 问答。

## 本地开发（Web 模式）

```bash
npm install
npm run dev
```

## 桌面客户端本地打包（Electron）

要求 Node.js 22+：

```bash
# 仅构建前端与 Electron 主/后端产物（输出到 dist/ 与 dist-electron/）
npm run desktop:build

# 生成当前系统的可运行目录（不打安装包）
npm run desktop:pack

# 打包当前系统安装包（输出到 release/）
npm run desktop:dist
```

桌面版默认将本地 SQLite 数据库和加密凭据保存在系统的应用数据目录（`app.getPath('userData')/data`），升级安装包不会覆盖个人数据。

## GitHub Actions 自动编译与发布（Windows / macOS / Linux）

仓库已配置两个工作流：

1. `.github/workflows/ci.yml`：每次推送到 `main`/`master` 或 PR 时，在 Ubuntu / Windows / macOS 上自动运行单元测试、TypeScript 检查与桌面产物编译。
2. `.github/workflows/release.yml`：在本地打版本 Tag 并推送到 GitHub 后，自动在云端三平台并行编译并发布 **GitHub Release**：

```bash
git add .
git commit -m "chore: release BeaconDesk v1.0.0"
git tag v1.0.0
git push origin main --tags
```

构建完成后，GitHub Releases 页面将自动产出（均含免安装版）：
- **Windows (x64)**：`BeaconDesk-*-win-x64-setup.exe`（安装版）、`BeaconDesk-*-win-x64-portable.exe`（单文件免安装版）与 `BeaconDesk-*-win-x64-portable.zip`（绿色免安装压缩包）
- **macOS (arm64 / x64)**：`BeaconDesk-*-mac-arm64.dmg` / `BeaconDesk-*-mac-x64.dmg`（安装镜像）与 `.zip`（免安装 `.app` 压缩包）
- **Linux (x64)**：`BeaconDesk-*-linux-x64.AppImage`（单文件免安装）、`BeaconDesk-*-linux-x64.tar.gz`（免安装压缩包）与 `BeaconDesk-*-linux-x64.deb`（安装包）

也可以在 GitHub 仓库的 **Actions → Build & Release Desktop Clients → Run workflow** 手动触发三平台预编译测试。
