# Project Context: Craft Clone (macOS Local-First & Agent-Native)

你正在协助开发一个 1:1 复刻 macOS "Craft" 应用的本地专属知识库，技术栈为 **Tauri v2 (Rust) + React 19 + TypeScript + Tailwind CSS + Radix UI + TipTap + Framer Motion + Zustand + SQLite**。

完整架构与产品规划请始终参考：`@docs/craft_clone_spec.md`。

## 核心开发铁律（必须严格遵守）
1. **极致 macOS 原生质感（杜绝网页感）**：
   - 非文本编辑区域必须加 `select-none`，禁止出现浏览器默认的蓝色焦点外框与原生右键菜单。
   - 严格对齐 macOS 视觉规范：细腻的 1px 半透明边框（`border-black/5` / `dark:border-white/10`）、克制的阴影层级、毛玻璃背景（Vibrancy）、`-webkit-font-smoothing: antialiased`。
   - 所有 UI 过渡与状态变化必须使用 Framer Motion 的物理弹簧动画（参考：`stiffness: 350, damping: 30`），禁止生硬的突变或廉价的线性动画。
2. **数据与状态分离**：
   - 所有持久化操作通过 Tauri IPC (`invoke`) 交由 Rust 后端操作 SQLite，前端禁止直接写死数据或依赖 `localStorage` 作为主存储。
   - 保持 Block 数据结构的纯净与可扩展性，确保外部 Agent 通过 MCP/API 写入的 Block 与前端编辑器完全兼容。
   - **Mounted Vault**：Blog-Notes 以 Markdown 文件为唯一事实源。应用经 Tauri IPC 访问，由 Rust 写入 Frontmatter、模板派生笔记、Inbox 快采或发布登记。已存在的正文只读，Vault 不进入 Craft 的 SQLite 空间。
3. **代码质量与渐进式验证**：
   - 组件拆分清晰，TypeScript 严格类型检查，禁止使用 `any`。
   - 每次修改完成后，确保 Rust 端 (`cargo check`) 和前端 (`tsc --noEmit`) 无报错。
