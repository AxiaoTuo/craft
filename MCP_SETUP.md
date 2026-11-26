# XT Craft 本地 MCP Server 与 HTTP API 接入指南

XT Craft 在 Tauri Rust 后端内嵌了基于 **Axum** 的本地 Agent 服务，仅绑定本机回环地址 `127.0.0.1`（默认端口 `27124`），同时提供：

- **MCP Streamable HTTP**（协议版本 `2025-06-18` / `2025-03-26`）：`http://127.0.0.1:27124/mcp`
- **MCP over HTTP + SSE**（协议版本 `2024-11-05`）：`http://127.0.0.1:27124/sse`
- **REST HTTP API**：`http://127.0.0.1:27124/api/v1`

当外部 Agent 创建页面或追加内容块时，Rust 后端会立即在事务提交后通过 Tauri Event `db:blocks-changed` 广播变更的 `parent_id`，前台 Craft 画布与侧边栏将**毫秒级无感热刷新**。

---

## 1. 获取或自定义本地 API Token

首次启动 XT Craft 时，应用会自动生成高强度本地鉴权密钥（形如 `xtc_...`）并持久化到 macOS 应用数据目录（权限 `0600`）：

```text
~/Library/Application Support/com.xtcraft.desktop/mcp_config.json
```

你可以通过以下任一方式查看或自定义配置：

1. **在应用内一键复制（推荐）**：点击 XT Craft 顶部工具栏右侧的 **`MCP`** 按钮（或左下角状态栏 `SQLite + MCP · Ready`），即可查看/轮换 API Token，并一键复制自动填入真实密钥的 Cursor / Claude Desktop 配置 JSON。
2. **编辑配置文件 `mcp_config.json`**：
   ```json
   {
     "port": 27124,
     "apiToken": "xtc_replace_with_your_local_token",
     "authEnabled": true
   }
   ```
3. **环境变量覆盖**（适合开发调试或自动化启动）：
   - `XT_CRAFT_MCP_PORT=27124`
   - `XT_CRAFT_API_TOKEN=xtc_your_custom_secret`

> **鉴权传递方式**：所有受保护端点均支持以下三种方式之一传入密钥：
> 1. `Authorization: Bearer <YOUR_API_TOKEN>`（推荐）
> 2. `X-API-Key: <YOUR_API_TOKEN>`
> 3. URL 查询参数 `?token=<YOUR_API_TOKEN>`（适用于不支持自定义 Header 的纯 SSE 客户端）

---

## 2. 在 Cursor 中接入

编辑 `~/.cursor/mcp.json`（或项目级 `.cursor/mcp.json`），将 `<YOUR_XT_CRAFT_TOKEN>` 替换为应用内显示的实际 Token：

### 方式 A：Streamable HTTP（推荐）

```json
{
  "mcpServers": {
    "xt-craft": {
      "url": "http://127.0.0.1:27124/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_XT_CRAFT_TOKEN>"
      }
    }
  }
}
```

### 方式 B：MCP over SSE

```json
{
  "mcpServers": {
    "xt-craft": {
      "url": "http://127.0.0.1:27124/sse?token=<YOUR_XT_CRAFT_TOKEN>"
    }
  }
}
```

---

## 3. 在 Claude Desktop / Claude Code 中接入

### Claude Desktop (`claude_desktop_config.json`)

打开配置文件 `~/Library/Application Support/Claude/claude_desktop_config.json`，通过官方轻量桥接器 `mcp-remote` 连接本地 Streamable HTTP 端点并携带 Bearer Token：

```json
{
  "mcpServers": {
    "xt-craft": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://127.0.0.1:27124/mcp",
        "--header",
        "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>"
      ]
    }
  }
}
```

### Claude Code CLI 一键挂载

```bash
claude mcp add --transport http xt-craft http://127.0.0.1:27124/mcp \
  --header "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>"
```

---

## 4. 核心 Agent Tools 说明（共 9 个 MCP Tools）

| Tool 名称 | 参数签名 | 核心能力说明 |
| :--- | :--- | :--- |
| `search_knowledge` | `(query: string, limit?: number, space_id?: string)` | 基于 SQLite FTS5 全文检索引擎毫秒级搜索所有页面、嵌套卡片与段落块（自动兼容短词中文检索），返回 `page_id`、`block_id`、面包屑路径与上下文摘要。传空字符串 `""` 可列出最近更新的页面。 |
| `semantic_search_knowledge` | `(query: string, limit?: number, space_id?: string, mode?: "hybrid" \| "semantic" \| "fts")` | 基于本地 SQLite **256 维多语种向量引擎 (`xt-local-hash-v1`)** 与 **FTS5** 的 **Reciprocal Rank Fusion (RRF, k=60)** 混合语义检索工具（RAG）。支持默认 `hybrid`（全文+向量融合）、`semantic`（纯余弦相似度召回）和 `fts` 模式，返回归一化相关度 `score` 与召回来源 `match_source`。 |
| `list_workspace_structure` | `(space_id?: string)` | 返回知识库中的空间（Spaces）、文件夹（Folders）及活跃页面/嵌套子卡片的完整层级拓扑（含各节点子块计数与归属关系），方便 Agent 浏览与整理知识库结构。 |
| `get_page_markdown` | `(page_id: string)` | 将指定页面或子卡片完整序列化为干净的 Markdown（含标题层级、待办状态、提示框、代码块、行内格式与子卡片预览）。传入 `"today"` 或 `"daily"` 可直接读取今日 Daily Note。 |
| `create_page` | `(parent_id?: string, title: string, markdown_content: string, subtitle?: string, icon?: string)` | 创建新页面或嵌套子卡片，自动将 Markdown 解析为标准内部 Craft Block 树写入 SQLite 并实时同步向量索引：<br>• `parent_id` 留空：在默认空间创建顶层页面<br>• `parent_id` 为文件夹 ID（如 `"folder-mcp"`）：在该文件夹下创建页面<br>• `parent_id` 为已有页面/卡片 ID：在其内部创建可触发 Framer Motion Hero 展开的**嵌套子卡片（Card）** |
| `append_to_page` | `(page_id: string, markdown_content: string)` | 向指定页面或子卡片末尾追加 Markdown 块（使用 Fractional Indexing 保持顺序并自动生成向量嵌入）。传入 `"today"` 或 `"daily"` 可自动定位（若不存在则自动新建）今日 Daily Note 并追加内容。 |
| `update_page_markdown` | `(page_id: string, markdown_content: string, title?: string, subtitle?: string)` | 以原子事务替换指定页面或嵌套子卡片的全部子块内容（完整保留原 `page_id`、文件夹/空间归属与页面视觉样式，可选更新主/副标题），自动更新向量索引并广播 `db:blocks-changed` 热刷新前台编辑器。 |
| `delete_page_or_block` | `(id: string, restore?: boolean)` | 将指定页面、子卡片或块子树软删除移入废纸篓（同步移除向量条目）；传入 `restore: true` 可从废纸篓无损恢复并自动重建向量，同时广播 `db:blocks-changed` 实时同步前台 UI。 |
| `create_folder` | `(name: string, space_id?: string, parent_id?: string, icon?: string, accent_color?: string)` | 在 SQLite 中新建顶层或嵌套文件夹（可自定义 Lucide 图标名与主题色），并广播 `db:blocks-changed` 实时刷新左侧边栏目录树。 |

### 本地 SQLite Vector RAG 架构说明

XT Craft 在本地单文件 SQLite 中内置了零外部网络依赖、完全离线的双通道向量检索引擎（`src-tauri/src/vector.rs` + `block_embeddings` 表）：

- **256 维多语种局部语义向量（`xt-local-hash-v1`）**：针对中英文混合知识库优化，联合提取 CJK 单字（Unigram）、重叠双字词（Bigram）、英文小写词元与 3-gram 字符子词，对标题施加 `1.8×` 权重加成，经带符号特征哈希投影至 256 维 `f32` 向量并完成 L2 归一化，以小端 `BLOB` 存入 SQLite `block_embeddings`。
- **增量去重与全生命周期自动同步**：通过 128-bit `content_hash` 避免重复计算；应用启动时自动回填缺失向量（100% 覆盖）；所有前台编辑、废纸篓删改恢复、以及外部 Agent 的 `create_page` / `append_to_page` / `update_page_markdown` / `delete_page_or_block` 写操作均在事务内自动维护 `block_embeddings`。
- **FTS5 + 向量 RRF 混合融合（`k = 60`）**：在默认 `hybrid` 模式下，同时执行 SQLite FTS5 trigram 检索与余弦相似度扫描（阈值 `>= 0.12` 过滤噪音），通过 Reciprocal Rank Fusion 融合排序，并输出 `match_source`（`hybrid` / `semantic` / `fts`）与 `[0.0, 1.0]` 归一化得分。

### 支持自动解析为原生 Craft Block 的 Markdown 语法

- **多级标题**：`#` / `##` / `###` → `heading`（自动去重与页面主标题重复的首行 `# Title`）
- **待办清单**：`- [ ] 待办` / `- [x] 已完成` → `todo`
- **列表**：`- 无序项` → `bullet`；`1. 有序项` → `numbered`
- **Craft 提示框（Callout）**：`> [!NOTE]`、`> [!TIP]`、`> [!IMPORTANT]`、`> [!WARNING]`、`> [!CAUTION]` 或 `> 💡 提示文本` → `callout`
- **引用与分割线**：`> 引用文本` → `quote`；`---` → `divider`
- **代码块与表格**：```` ```rust ```` → `code`（自动匹配语法高亮语言）
- **内联嵌套子卡片**：
  ```markdown
  :::card 子卡片标题 | 子卡片副标题
  这里的内容会自动写入该子卡片内部的嵌套画布中
  :::
  ```
- **行内富文本标记**：`**加粗**`、`*斜体*`、`~~删除线~~`、`` `行内代码` ``、`[超链接](https://...)` 自动转为 TipTap 原生 `inlineContent` Marks。

---

## 5. 自定义 Agent 直接调用 REST HTTP API 示例

### 5.1 健康检查
```bash
curl http://127.0.0.1:27124/health
```

### 5.2 全文检索知识库 (`search_knowledge`)
```bash
curl -G "http://127.0.0.1:27124/api/v1/search" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>" \
  --data-urlencode "q=弹簧" \
  --data-urlencode "limit=5"
```

### 5.2.1 混合语义向量检索 (`semantic_search_knowledge`)
```bash
# POST Tool 端点（支持 hybrid / semantic / fts 三种模式）
curl -X POST "http://127.0.0.1:27124/api/v1/tools/semantic_search_knowledge" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "macOS 毛玻璃微交互与本地 RAG 架构",
    "mode": "hybrid",
    "limit": 8
  }'

# 也支持 GET 快捷端点
curl -G "http://127.0.0.1:27124/api/v1/semantic-search" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>" \
  --data-urlencode "q=毛玻璃弹簧动效" \
  --data-urlencode "mode=semantic" \
  --data-urlencode "limit=5"
```

### 5.3 读取页面 Markdown (`get_page_markdown`)
```bash
curl "http://127.0.0.1:27124/api/v1/pages/doc-craft-architecture/markdown" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>"
```

### 5.4 创建新页面或嵌套子卡片 (`create_page`)
```bash
curl -X POST "http://127.0.0.1:27124/api/v1/tools/create_page" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "parent_id": "folder-mcp",
    "title": "本地 Agent 记忆沉淀规范",
    "markdown_content": "> [!TIP]\n> 所有由外部 Agent 写入的块都会通过 `db:blocks-changed` 实时同步到前台画布。\n\n## 核心步骤\n- [x] 先调用 `search_knowledge` 检索上下文\n- [ ] 调用 `append_to_page` 将每日复盘写入 `today`"
  }'
```

### 5.5 向今日 Daily Note 追加块 (`append_to_page`)
```bash
curl -X POST "http://127.0.0.1:27124/api/v1/tools/append_to_page" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "page_id": "today",
    "markdown_content": "## 🤖 Agent 后台汇总\n- 已完成今日代码评审与知识归档"
  }'
```

### 5.6 检视知识库拓扑结构 (`list_workspace_structure`)
```bash
curl -X POST "http://127.0.0.1:27124/api/v1/tools/list_workspace_structure" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "space_id": "space-personal" }'

# 也支持 GET 快捷端点
curl "http://127.0.0.1:27124/api/v1/workspace?space_id=space-personal" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>"
```

### 5.7 原子覆盖更新页面正文 (`update_page_markdown`)
```bash
curl -X POST "http://127.0.0.1:27124/api/v1/tools/update_page_markdown" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "page_id": "doc-craft-architecture",
    "title": "Craft 本地复刻版：双通道 Agent-Native 架构蓝图",
    "subtitle": "已由 Agent 自动校对与更新",
    "markdown_content": "## 最新架构摘要\n- 保留原有 page_id 与视觉样式\n- [x] 原子替换子块并实时刷新画布"
  }'
```

### 5.8 软删除或恢复页面/块 (`delete_page_or_block`)
```bash
# 移入废纸篓（软删除）
curl -X POST "http://127.0.0.1:27124/api/v1/tools/delete_page_or_block" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "id": "doc-craft-architecture", "restore": false }'

# 从废纸篓恢复
curl -X POST "http://127.0.0.1:27124/api/v1/tools/delete_page_or_block" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "id": "doc-craft-architecture", "restore": true }'
```

### 5.9 新建文件夹 (`create_folder`)
```bash
curl -X POST "http://127.0.0.1:27124/api/v1/tools/create_folder" \
  -H "Authorization: Bearer <YOUR_XT_CRAFT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Agent 研究归档",
    "space_id": "space-agent",
    "icon": "Sparkles",
    "accent_color": "#10B981"
  }'
```

### 5.10 全部受保护 REST 端点速查

- `GET /health`、`GET /api/v1/health`（公开，仅返回服务状态，不暴露知识库内容）
- `GET /api/v1/workspace`、`POST /api/v1/tools/list_workspace_structure`
- `GET /api/v1/pages`、`POST /api/v1/pages`
- `GET /api/v1/search`、`POST /api/v1/tools/search_knowledge`
- `GET /api/v1/semantic-search`、`POST /api/v1/tools/semantic_search_knowledge`
- `GET /api/v1/pages/{page_id}/markdown`、`POST /api/v1/tools/get_page_markdown`
- `POST /api/v1/pages/{page_id}/append`、`POST /api/v1/tools/append_to_page`
- `POST /api/v1/tools/create_page`
- `POST /api/v1/tools/update_page_markdown`
- `POST /api/v1/tools/delete_page_or_block`
- `POST /api/v1/tools/create_folder`
