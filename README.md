# BeaconDesk · 灯塔情报台

单用户优先、本地隐私优先的个人情报搜集与 AI 资讯分析工作台，支持 Web 自托管（React + Express + SQLite）与跨平台桌面客户端（Windows / macOS / Linux）。

## 核心功能特性

- **多源聚合与大规模 OPML 导入**：支持 RSS / Atom / JSON Feed、新闻网站（自动探测站内 RSS + HTML 回退抽取）、**GitHub（Releases / Trending / 用户动态）**、**Reddit（子版块与热评）**、YouTube、Telegram、Email IMAP、Feedly 与 X；支持大规模 OPML（数百级订阅源）自动规范化去重导入与导出、批量连通性检测及一键清理失效源。
- **高效并发抓取、实时进度与即时中断**：支持可配置并发抓取工作池（1–20 路，默认 6 路，优先抓取高权重与最新条目、HTTP 304 增量跳过）；点击「同步全部」后顶部实时展示进度条、并发活跃源、新增/去重/异常计数与单源耗时明细，并支持随时点击「中断」立即取消未完成请求（中断不计入失败次数）。
- **日期分桶归档与高性能本地索引**：SQLite 复合索引 + 列表轻量投影（正文与关联数据按需加载），今日 Inbox 支持按「全部日期 / 今日 / 昨日 / 近 7 天 / 更早归档 / 指定具体日期」折叠浏览与分页加载，海量抓取后切换依然流畅。
- **场景化 AI 处理模板（Editorial Profiles）**：内置 4 套领域模板（突发科技与 AI 动态、工程深度博客与开源演进、财经宏观与市场催化、研究论文与深度观点素材），支持按分类、来源类型与关键词自动路由，并可自定义增删改 0–10 评分准则、准入阈值、提炼维度与简报配额。
- **两阶段 AI 漏斗与简报配额均衡**：采用 **Stage-1 批量快速初筛 → Stage-2 深度精炼与 AI 质评** 两阶段流水线，自动过滤标题党与低信噪比内容（Inbox 支持按模板筛选与一键「隐藏低分噪音」）；每日简报自动应用模板配额与分类上限，确保跨领域均衡呈现。
- **全文提取、历史前情脉络与社区热评**：阅读抽屉支持一键（或同步时自动）抓取网页原文正文，自动检索本地知识库历史条目生成前情脉络衔接并支持点击跳转，同时提取 Hacker News 与 Reddit 高赞社区评论辅助判断。
- **中英双语每日简报与 Markdown 导出**：支持手动或定时自动合成结构化每日简报（趋势脉络、必读精粹、行动建议与主编观察），支持中英双语生成与界面内「中文 / 双语对照」一键切换、复制或下载 `.md` 文件（同时提供 `GET /api/digests/:id/markdown?lang=zh|bilingual`），并支持 Webhook（飞书 / 钉钉 / 企业微信 / 自定义 JSON）或 Telegram Bot 定时推送。
- **内置标准 MCP Server**：内置 JSON-RPC 2.0 协议的 Streamable HTTP MCP 接口（`POST /api/mcp`），暴露 6 个情报工具与 2 个实时资源，支持独立 Bearer Token 鉴权与轮换，可直接接入 Claude Code、Cursor 等外部 AI 助手实时检索个人情报库。
- **全协议网络代理服务器支持**：支持 **HTTP / HTTPS / SOCKS5 / SOCKS4** 代理，内置 Clash / v2rayN 一键预设与代理地址快速粘贴解析；支持账号密码认证、直连绕过列表（Bypass）、独立控制是否用于订阅源抓取与 AI 大模型请求，以及代理连通性一键诊断。
- **三层去重、8 因子排序与 RAG 问答**：规范化 URL + 内容 SHA-256 + 64-bit SimHash 聚类去重，结合时效性、主题匹配、信源质量、AI 质评、MMR 多样性与反馈学习动态打分；内置关键词 + 语义混合检索与知识库问答。
- **多模型兼容与安全加固**：支持 DeepSeek、通义千问、Kimi、智谱 GLM、硅基流动、OpenAI、Google Gemini、Ollama 本地及任意 OpenAI 兼容接口；API 密钥、GitHub PAT 等平台凭据、MCP Token 与代理密码均在服务端采用 **AES-256-GCM 加密存储**且绝不回传明文；内置工作区访问锁与外部抓取内网 SSRF 防护。

## 内置 MCP Server 接入（Claude Code / Cursor）

在「系统设置 → 内置 MCP Server」中开启服务（建议生成独立的 Bearer Token），然后直接复制界面中的客户端 JSON 配置，或手动添加到 Claude Code / Cursor 的 MCP 配置中：

```json
{
  "mcpServers": {
    "beacondesk": {
      "url": "http://localhost:3000/api/mcp",
      "headers": {
        "Authorization": "Bearer <你的_MCP_Token>"
      }
    }
  }
}
```

- **可用工具（6 个）**：`get_must_read`、`search_intelligence`、`get_latest_digest`、`get_item_detail`、`list_profiles_and_sources`、`trigger_sync`
- **可用资源（2 个）**：`beacondesk://digest/latest`、`beacondesk://inbox/must-read`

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
