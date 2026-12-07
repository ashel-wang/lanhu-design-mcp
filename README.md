# lanhu-design-mcp

> **蓝湖 (Lanhu) MCP Server + CLI + Agent Skill for 1:1 Pixel-Perfect Design-to-Code (D2C)**  
> 零依赖提取蓝湖设计稿 100% 完整节点树、图层样式、本地切图资产与全分辨率预览图，基于 Chrome CDP 自动复用登录态（告别手动复制 Cookie），让 Claude Code / Cursor / Codex / Windsurf / Antigravity 直接实现像素级 1:1 UI 还原。

[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-blue)](#)
[![MCP Compatible](https://img.shields.io/badge/MCP-Stdio%20Server-orange)](https://modelcontextprotocol.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

---

## Why `lanhu-design-mcp`? | 为什么需要它？

绝大多数蓝湖 MCP / 转代码工具在实际工程中会直接失真，原因通常有 5 个：
1. **每次都要手动抓包复制 Cookie**：Cookie 一过期或切换分享页就报未登录，打断 AI Agent 工作流。
2. **依赖蓝湖 D2C（DDS）开关**：设计师未开启或 `d2c_url` 为空时直接罢工。
3. **不处理 PS / Sketch 原始 JSON 陷阱**：
   - `api/project/image` 返回的画板宽高经常比真实原图小 **4×**（例如 `480×1872.5` vs 实际 `1920×7490`），直接导致定位全错；
   - PS 稿 `info` 数组会重复展开节点，而 `board` 才是无重复的真实层级树；
   - PS 文本 `textStyle.size` 受 `_orgTransform` 影响被放大，真实渲染字号在 `impliedFontSize` / `textInfo.size`；
   - 带阴影切图实际按 `boundsWithFX` 导出，按 `bounds` 贴图会产生 5–20px 偏移；
   - 阿里云 OSS 预览图未携带 `Referer: https://lanhuapp.com/` 会返回 **HTTP 403**。
4. **未切图的位图 / 智能对象图层变“色块占位”**：设计师漏标切图时，传统 MCP 只输出空矩形。
5. **整组合成切图被重复拆解**：分组 `layerSection` 已导出整图时，Agent 若继续渲染内部子层会造成叠影。

`lanhu-design-mcp` 借鉴了 Figma 本地桥接工具的工程实践，以 **零 npm 依赖 Node.js 22+ 原生实现** 一次性解决以上全部问题，并输出与 Figma 读稿工具同构的本地产物目录。

---

## Feature Matrix | 方案对比

| 能力维度 | 传统手工 Cookie MCP | 蓝湖官方 D2C | **`lanhu-design-mcp`** |
|---|---|---|---|
| **登录鉴权** | 手动 F12 复制 `LANHU_COOKIE` | 依赖页面 UI | **Chrome CDP 自动读态**（也支持 `LANHU_COOKIE`） |
| **依赖安装** | Python / 第三方包 | — | **零依赖**（纯 Node.js 22+ 标准库） |
| **节点树完整度** | 依赖简化解析或 DDS | 强依赖 DDS 开启 | **直读原始 `json_url`**（PS `board` 去重 + Sketch/Figma `info`） |
| **坐标 / 字号纠偏** | 常踩 4× 缩放与 `_orgTransform` 坑 | 仅限 DDS 产物 | **自动修正** 4× 坐标、`impliedFontSize`、`boundsWithFX` |
| **OSS 切图下载** | 易遇 `403` / 串行慢 | 需手动下载 | **自动带 `Referer` 16 并发去重下载** |
| **漏切图位图兜底** | 丢图 / 占位块 | 丢图 | **自动从 `preview.png` 本地裁切 fallback** 并打标 |
| **使用形态** | 单一 MCP | 网页复制 | **MCP Server + CLI + Agent Skill 三合一** |

---

## Quick Start | 快速开始

### 前置要求
- **Node.js >= 22.0.0**（使用原生 `WebSocket` 与 `fetch`）
- 日常使用的 Chrome / Edge 已登录蓝湖，并开启远程调试（详见 [docs/chrome-cdp.md](./docs/chrome-cdp.md)）：
  - 在地址栏打开 `chrome://inspect/#remote-debugging` 并勾选 **Allow remote debugging for this browser instance**，或启动时加 `--remote-debugging-port=9222`。
  - 无浏览器环境（如 CI）也可通过 `LANHU_COOKIE` 环境变量传入。

### 方式一：作为 MCP Server 接入（Claude Code / Cursor / Codex / Windsurf）

在你的 AI 客户端 MCP 配置文件中加入：

```json
{
  "mcpServers": {
    "lanhu": {
      "command": "node",
      "args": ["/path/to/lanhu-design-mcp/bin/lanhu-design-mcp.mjs", "mcp"]
    }
  }
}
```

> 若通过 npm 全局安装或 `npx`：
> ```json
> {
>   "mcpServers": {
>     "lanhu": {
>       "command": "npx",
>       "args": ["-y", "lanhu-design-mcp", "mcp"]
>     }
>   }
> }
> ```

暴露的 MCP 工具：
- `lanhu_doctor` — 检测 Chrome CDP 与 `LANHU_COOKIE` 就绪状态
- `lanhu_list_artboards` — 从蓝湖项目链接列出全部画板 ID、名称与最新版本
- `lanhu_extract_artboard` — 导出完整节点树、本地切图、`image_map.json`、`preview.png` 到本地目录
- `lanhu_get_design_context` — 导出并返回裁剪后的结构化 JSON 上下文（适合直接对话生成代码）

### 方式二：作为 CLI 使用

```bash
# 1. 检测 Chrome CDP / Cookie 环境
node bin/lanhu-design-mcp.mjs doctor

# 2. 列出项目画板（传入蓝湖舞台页 URL）
node bin/lanhu-design-mcp.mjs list \
  --url "https://lanhuapp.com/web/#/item/project/stage?pid=00000000-0000-0000-0000-000000000001&tid=00000000-0000-0000-0000-000000000002&see=all"

# 3. 提取单个画板（支持 detailDetach 详情页 URL 或 stage URL + --artboard）
node bin/lanhu-design-mcp.mjs extract \
  --url "https://lanhuapp.com/web/#/item/project/detailDetach?pid=00000000-0000-0000-0000-000000000001&image_id=00000000-0000-0000-0000-000000000003&tid=00000000-0000-0000-0000-000000000002" \
  --out "./out/hero-banner"

# 4. 一键批量提取项目下全部画板
node bin/lanhu-design-mcp.mjs extract \
  --url "https://lanhuapp.com/web/#/item/project/stage?pid=00000000-0000-0000-0000-000000000001&tid=00000000-0000-0000-0000-000000000002" \
  --all \
  --out "./out/project"
```

### 方式三：作为 Agent Skill 使用（推荐用于 Claude Code / Codex / Antigravity）

将本仓库的 [`SKILL.md`](./SKILL.md) 复制或软链到你的 Agent Skills 目录（例如 `~/.claude/skills/lanhu-design-mcp/SKILL.md` 或 `~/.gemini/config/skills/lanhu-design-mcp/SKILL.md`），让 Agent 先通过 CLI 提取到磁盘再按需读取，比通过 MCP 一次性塞入数万行 JSON 更省 Token 且更稳定。

---

## Output Directory Layout | 输出产物结构

每次 `extract` 会产出与 Figma 桥接规范完全一致的自包含目录（详见 [docs/output-schema.md](./docs/output-schema.md)）：

```text
<out>/
├── node_data.json     # 归一化全量节点树（含隐藏层、文本多段样式、渐变/描边/阴影、矢量路径、placementBox）
├── image_map.json     # 资产索引：hash / crop_<id> → 本地文件、实际宽高、来源（lanhu_slice / preview_crop_fallback）
├── manifest.json      # 提取统计与告警（节点计数、切图计数、4× 缩放告警、fallback 裁切清单）
├── preview.png        # 画板全分辨率渲染基准图（用于视觉对比与像素回归）
├── raw_lanhu.json     # 蓝湖原始 json_url 归档
└── assets/            # 并发去重下载的 PNG / SVG 切图与自动兜底裁切图
```

---

## Development & Tests | 本地开发与测试

```bash
git clone https://github.com/ashel-wang/lanhu-design-mcp.git
cd lanhu-design-mcp
npm test
```

所有核心模块均为纯 ESM，无构建步骤、无 `node_modules`。

---

## Keywords / 检索关键词

蓝湖 MCP · Lanhu MCP Server · Lanhu Design to Code · 蓝湖设计稿转代码 · 蓝湖切图导出 · 蓝湖 1:1 还原 · Chrome CDP · Claude Code · Cursor · Codex · Antigravity Skill
