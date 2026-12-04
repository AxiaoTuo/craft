# Project Context: XT_Carft — Blog-Notes AI 知识库 Mac 客户端与服务端

你正在协助开发专属个人 AI 知识库 **Blog-Notes** 的 macOS 原生客户端（`xt-craft`）与独立 Linux 核心服务端（`kb-server`），技术栈为 **Tauri v2 (Rust) + Axum + React 19 + TypeScript + Tailwind CSS + Radix UI + TipTap + Framer Motion + Zustand + SQLite**。

完整架构与产品规划请始终参考：`@docs/craft_clone_spec.md` 与 `@docs/blog_notes_vault_design.md`。

## 核心开发铁律（必须严格遵守）
1. **极致 macOS 原生质感（杜绝网页感）**：
   - 非文本编辑区域必须加 `select-none`，禁止出现浏览器默认的蓝色焦点外框与原生右键菜单。
   - 严格对齐 macOS 视觉规范：细腻的 1px 半透明边框（`border-black/5` / `dark:border-white/10`）、克制的阴影层级、毛玻璃背景（Vibrancy）、`-webkit-font-smoothing: antialiased`。
   - 所有 UI 过渡与状态变化必须使用 Framer Motion 的物理弹簧动画（参考：`stiffness: 350, damping: 30`），禁止生硬的突变或廉价的线性动画。
2. **知识库唯一事实源（SSOT）与服务端架构**：
   - **Blog-Notes** 六区 Markdown 文件及 `90_System/scripts/validate_kb.py` 是知识库的唯一事实源（SSOT）。
   - Mac 客户端通过统一协议（远程 `kb-server` HTTP+SSE 搭配本地离线缓存，或本地 Tauri IPC）读写知识库；前端禁止直接绕过服务端/Rust 引擎操作磁盘文件。
   - **六区分级读写**：创作区（`30_Me/*`、`40_Content/ideas/*`、`40_Content/drafts/*`）默认启用正文编辑；沉淀区（`00_Inbox/*`、`10_Sources/*`、`20_Knowledge/*`、`40_Content/published/*`）默认只读防误触，支持显式解锁微调正文；`90_System/catalog.md` 永久只读。所有写回必须携带 `expectedHash` 并通过 `validate_kb.py` 校验门禁（新增 error 自动回滚）。
3. **代码质量与渐进式验证**：
   - 组件拆分清晰，TypeScript 严格类型检查，禁止使用 `any`。
   - 每次修改完成后，确保 Rust 端 (`cargo check --bins`) 和前端 (`npm run typecheck`, `npm run test:unit`) 无报错。
