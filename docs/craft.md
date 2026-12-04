# Craft 本地复刻版（Agent-Native）技术架构与产品规划

## 1. 项目定位与核心目标

本项目旨在 1:1 复刻 macOS 效率应用 **Craft** 的核心编辑体验、视觉设计语言与物理级微交互动效，并打破原版应用数据封闭的痛点，将其打造为一个**本地优先（Local-First）、原生面向 AI Agent（Agent-Native）的个人知识库**。

* **使用场景**：纯本地单机专属版，服务于个人知识管理，同时支持外部 AI Agent 读写笔记、维护知识库、无缝融入个人 AI 工作流。
* **技术路线**：采用 **Tauri v2 + React**，借助成熟的前端编辑器生态与 AI 辅助编程效率快速落地，并通过 macOS 原生窗口能力还原原生质感。
* **第一阶段边界**：聚焦**“单机版核心块级编辑体验 + 1:1 视觉与动效”**，暂不引入多人实时协作（CRDT）、云端同步、白板与公开网页发布功能。

---

## 2. 核心系统架构：Rust 统一数据层 + 双端接口

为了同时兼顾“1:1 丝滑 UI 交互”与“外部 Agent 友好接入”，系统采用双通道架构：

```text
+-----------------------------------+      +------------------------------------+
|       前端 UI 层 (React + TS)      |      |    外部 AI Agents / AI 工作流       |
|  - TipTap 块级编辑器 & Card 视图    |      |  (Claude, Cursor, 自建 Agent 等)   |
|  - Framer Motion Hero 转场动效     |      +-----------------+------------------+
|  - Tailwind + Radix UI 三栏壳子    |                        |
+-----------------+-----------------+                        | MCP Protocol / HTTP API
                  | Tauri IPC & Events                       v
+-----------------+------------------------------------------+------------------+
|                         Tauri v2 后端引擎 (Rust)                               |
|  +-----------------------------+      +------------------------------------+  |
|  |   核心业务与事件总线 (Core)   | <--> |  本地 Agent 服务 (MCP / Axum API)   |  |
|  +--------------+--------------+      +------------------------------------+  |
|                 | (写入变更通过 Tauri Event 实时推送给前端刷新)                   |
|  +--------------v----------------------------------------------------------+  |
|  |         本地存储引擎: SQLite (rusqlite / sqlx) + FTS5 + sqlite-vec        |  |
|  +-------------------------------------------------------------------------+  |
+-------------------------------------------------------------------------------+
```

* **前端（React + TypeScript）**：专注高帧率 UI 渲染、块级编辑、拖拽排序与物理动效。
* **本地存储（SQLite）**：单文件本地数据库，原生支持 **FTS5 全文检索**，预留 `sqlite-vec` 扩展位用于后续本地向量检索（RAG）。
* **Agent 接入层（Local MCP Server / HTTP API）**：在 Rust 后端内嵌轻量级服务，对外暴露标准工具（如 `create_page`、`append_blocks`、`search_knowledge`）。外部 Agent 写入数据后，后端通过 Tauri Event 实时通知前端更新视图。

---

### Blog-Notes AI 知识库深度融合与服务端化（v3）

本项目已深度融合转型为个人 AI 知识库 **Blog-Notes** 的专属 Mac 客户端，同时提供可独立部署到 Linux 服务器的 Rust 守护进程 **`kb-server`**。知识库以六区 Markdown 文件为唯一事实源（SSOT），通过统一的 HTTP + SSE + Remote MCP 协议（或本地 Tauri IPC）驱动全部 Craft 原生界面（卡片墙、日历、任务、层级标签、模板、四合一检查器与块级编辑），并支持按六区分级读写、服务端内建 Agent 两阶段精读审批与一键双平台扩写。详细契约见 [深度融合与服务端架构设计（v3）](blog_notes_vault_design.md)。

---

## 3. 黄金技术栈选型

| 模块 | 选型方案 | 选型理由 |
| :--- | :--- | :--- |
| **桌面容器** | **Tauri v2** | 基于 macOS 原生 `WKWebView`，内存占用低、启动快，原生支持系统菜单与窗口控制。 |
| **macOS 原生质感** | `window-vibrancy` + `titleBarStyle: "Overlay"` | 隐藏默认标题栏，保留左上角原生红绿灯，为侧边栏提供真正的 `NSVisualEffectView` 毛玻璃材质。 |
| **块级编辑器** | **TipTap (ProseMirror)** | 扩展性极强，便于深度定制 Craft 独有的 **Card 节点**、块级选区及右侧样式检查器联动。 |
| **动效引擎** | **Framer Motion** | 核心利用 `layoutId` 实现卡片平滑展开成子页面的 Hero 转场，支持弹簧物理参数调优。 |
| **UI 与样式** | **Tailwind CSS + Radix UI** | 快速还原 Craft 的阴影、圆角、深浅色 Design Tokens，提供无障碍的弹窗、悬浮菜单与快捷键。 |
| **状态管理** | **Zustand** | 轻量无样板代码，适合管理文档树、当前激活页面、选中 Block 与右侧检查器的高频联动。 |

---

## 4. 三大“灵魂级”细节设计规范

### 4.1 “万物皆块”与“块转卡片（Card）”数据模型
* 所有页面（Page）、卡片（Card）和普通块（Text, Heading, Todo, Code, Image）统一存储在 `blocks` 表中。
* **核心字段**：
  * `id` (UUID)
  * `parent_id` (指向父级 Page 或 Card 的 `id`)
  * `type` (`page` | `card` | `text` | `heading` | `todo` | `code` | `image` | `callout`)
  * `content` (JSON 结构，存储富文本内容与内联标记)
  * `style` (JSON 结构，存储背景色、卡片封面、对齐方式、字体风格)
  * `rank` (使用 **Fractional Indexing** 字符串排序，拖拽排序只需更新单个块的 `rank`)
* **渲染机制**：当一个块转换为 `card` 时，在父页面中渲染为 TipTap 的 **Custom NodeView（卡片组件）**；点击后视图切换到以该 `card.id` 为根节点的子页面。

### 4.2 标志性 Hero 共享元素转场与弹簧动效
* 使用 Framer Motion 的 `layoutId={`card-${block.id}`}` 绑定父页面卡片容器与子页面主容器。
* 统一采用物理弹簧曲线（参考基准：`type: "spring", stiffness: 350, damping: 30, mass: 0.8`），覆盖侧边栏折叠、卡片展开/收起、斜杠菜单弹出等全部交互。

### 4.3 消除 WebView“网页感”的强制约束
* **禁止误选**：所有非文本编辑区强制添加 `select-none`，禁用浏览器默认右键菜单，替换为仿 Craft 的毛玻璃自定义上下文菜单。
* **滚动与回弹**：全局禁用 `overscroll-behavior: none`，仅在文档编辑区保留细腻的 macOS 风格滚动条。
* **字体渲染**：开启 `-webkit-font-smoothing: antialiased`，默认字体栈对齐系统原生（`-apple-system, BlinkMacSystemFont, "SF Pro Text"`）。
* **原生快捷键**：全局支持 `Cmd+K`（快速搜索/命令面板）、`Cmd+\`（折叠侧边栏）、`Cmd+Shift+L`（切换深浅色主题）、`Cmd+[` / `Cmd+]`（页面历史前进后退）。

---

## 5. 分阶段落地路线图

### Phase 1：1:1 原生壳子与视觉系统（3-5 天）
* 初始化 Tauri v2 + React + TypeScript + Tailwind 项目。
* 配置 macOS 沉浸式标题栏（Overlay + 拖拽区 + 避让红绿灯）与侧边栏原生毛玻璃效果。
* 完成 Craft 风格三栏布局（左侧毛玻璃导航栏 + 中间画布/卡片墙 + 右侧样式检查器）与深浅色主题系统。

### Phase 2：块级编辑器核心体验（1-2 周）
* 接入 TipTap，实现基础块（标题、正文、待办、引用、代码块、图片、分割线）。
* 实现块左侧悬停拖拽手柄（Drag Handle）与拖拽排序动效。
* 实现 `/` 斜杠命令菜单、选中文本悬浮工具栏（Bubble Menu），以及右侧样式检查器实时控制当前选中块的样式。

### Phase 3：灵魂交互与本地持久化（1 周）
* 接入 Rust + SQLite（含 FTS5 全文索引）实现毫秒级本地自动保存。
* 实现“块转卡片（Card）”Custom NodeView 及 Framer Motion 嵌套页面 Hero 展开/收起动效、顶部面包屑导航。
* 实现 `Cmd+K` 全局搜索弹窗与 Daily Notes 基础视图。

### Phase 4：Agent-Native 接入层（3-5 天）
* 在 Rust 后端内嵌本地 MCP Server（或 HTTP API），提供 `search_notes`、`get_page`、`create_page`、`append_markdown_as_blocks` 等工具。
* 实现 Markdown 到内部 Block 树的自动解析，以及外部写入后通过 Tauri Event 触发前端 UI 实时热更新。