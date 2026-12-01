# BeaconDesk · 灯塔情报台

单用户优先、本地隐私优先的个人情报搜集与 AI 资讯分析工作台，支持 Web 自托管（React + Express + SQLite）与跨平台桌面客户端（Windows / macOS / Linux）。

## 核心功能特性

- **多源聚合与大规模 OPML 导入**：支持 RSS / Atom / JSON Feed、新闻网站（自动探测站内 RSS + HTML 回退抽取）、YouTube、Telegram、Email IMAP、Feedly 与 X；支持大规模 OPML（数百级订阅源）自动规范化去重导入与导出、批量连通性检测及一键清理失效源。
- **高效并发抓取、实时进度与即时中断**：支持可配置并发抓取工作池（1–20 路，默认 6 路，优先抓取高权重与最新条目、HTTP 304 增量跳过）；点击「同步全部」后顶部实时展示进度条、并发活跃源、新增/去重/异常计数与单源耗时明细，并支持随时点击「中断」立即取消未完成请求（中断不计入失败次数）。
- **全协议网络代理服务器支持**：支持 **HTTP / HTTPS / SOCKS5 / SOCKS4** 代理，内置 Clash / v2rayN 一键预设与代理地址快速粘贴解析；支持账号密码认证、直连绕过列表（Bypass）、独立控制是否用于订阅源抓取与 AI 大模型请求，以及代理连通性一键诊断。
- **AI 自动分类整理与每日简报**：支持订阅类别的增删改及一键 AI 自动分类与追踪主题扩充；支持手动或后台定时自动合成结构化每日简报（趋势洞察、必读精粹、行动建议与导读），并可通过 Webhook（飞书 / 钉钉 / 企业微信 / 自定义 JSON）或 Telegram Bot 定时推送。
- **三层去重、8 因子排序与 RAG 问答**：规范化 URL + 内容 SHA-256 + 64-bit SimHash 聚类去重，结合时效性、主题匹配、信源质量、MMR 多样性与反馈学习动态打分；内置关键词 + 语义混合检索与知识库问答。
- **多模型兼容与安全加固**：支持 DeepSeek、通义千问、Kimi、智谱 GLM、硅基流动、OpenAI、Google Gemini、Ollama 本地及任意 OpenAI 兼容接口；API 密钥、平台凭据与代理密码均在服务端采用 **AES-256-GCM 加密存储**且绝不回传明文；内置工作区访问锁与外部抓取内网 SSRF 防护。

## 本地开发与验证（Web 模式）

要求 **Node.js 22+**：

```bash
# 安装依赖
npm install

# 启动开发环境（Vite + Express，默认端口 3000）
npm run dev

# 运行核心逻辑与服务端集成测试
npm test

# TypeScript 类型检查
npm run lint

# 构建生产前端产物
npm run build
```

> 可参考 `.env.example` 配置可选环境变量（如 `GEMINI_API_KEY`、`APP_PASSWORD`、`APP_ENCRYPTION_KEY`、`LLM_*` 等）；未手动配置页面代理时，服务端也可自动识别 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` 环境变量。

## 桌面客户端本地打包（Electron）

```bash
# 构建前端、后端服务 bundle 与 Electron 主进程产物（输出到 dist/ 与 dist-electron/）
npm run desktop:build

# 生成当前系统的免打包可运行目录（不生成安装包）
npm run desktop:pack

# 打包当前系统安装包与免安装包（输出到 release/）
npm run desktop:dist
```

桌面客户端默认将本地 SQLite 数据库（`intel.db`）和加密凭据保存在系统的应用数据目录（`app.getPath('userData')/data`），升级或重装客户端不会覆盖个人数据。

## GitHub Actions 自动编译与发布（Windows / macOS / Linux）

仓库已内置两个工作流：

1. **`.github/workflows/ci.yml`**：每次推送到 `main` / `master` 或发起 Pull Request 时，在 Ubuntu / Windows / macOS 三平台上自动执行 `npm test`、`npm run lint` 与 `npm run desktop:build`。
2. **`.github/workflows/release.yml`**：推送版本 Tag 后，自动在云端三平台并行打包并发布 **GitHub Release**：

```bash
git add .
git commit -m "chore: release BeaconDesk v1.0.0"
git tag v1.0.0
git push origin main --tags
```

也可以在 GitHub 仓库的 **Actions → Build & Release Desktop Clients → Run workflow** 中手动触发：
- **填入版本号（如 `v1.0.0`）**：自动同步版本号、编译三平台安装包并创建/更新对应的 **GitHub Release**；
- **留空**：仅执行三平台预编译并将安装包作为 Workflow Artifacts 上传留存 14 天。

发布产物清单（均包含安装版与免安装版）：
- **Windows (x64)**：`BeaconDesk-*-win-x64-setup.exe`（安装版）、`BeaconDesk-*-win-x64-portable.exe`（单文件免安装版）、`BeaconDesk-*-win-x64-portable.zip`（绿色免安装压缩包）
- **macOS (arm64 / x64)**：`BeaconDesk-*-mac-arm64.dmg` / `BeaconDesk-*-mac-x64.dmg`（安装镜像）、`BeaconDesk-*-mac-arm64.zip` / `BeaconDesk-*-mac-x64.zip`（免安装 `.app` 压缩包）
- **Linux (x64)**：`BeaconDesk-*-linux-x64.AppImage`（单文件免安装）、`BeaconDesk-*-linux-x64.tar.gz`（免安装压缩包）、`BeaconDesk-*-linux-x64.deb`（安装包）
