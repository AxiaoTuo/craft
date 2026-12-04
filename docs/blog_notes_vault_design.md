# XT_Carft × Blog-Notes AI 知识库深度融合与服务端架构设计方案（v3）

> **核心定位**：XT_Carft 全面转型为面向个人 AI 知识库 `Blog-Notes` 的**唯一专属 Mac 客户端**，核心知识引擎支持独立部署为 Linux 服务端守护进程 **`kb-server`**。Markdown 文件依然是知识库的**唯一事实源（SSOT）**；Mac App 与远程服务端通过统一的 HTTP/SSE/MCP 协议协同，彻底告别「双轨切换入口」，将原有 Craft 原生重组件（卡片墙、日历时间线、待办聚合、层级标签、模板库、块级编辑器、四合一右侧检查器与 `⌘K` 全局搜索）全面绑定并驱动 Blog-Notes 的六区生命周期。
>
> **修订记录**
> - v1：四大视图驾驶舱方案。
> - v2（2026-12-03）：确立 `validate_kb.py --json`、主编队列首屏、并发哈希锁、只读阅读复用与 `vault://` 协议。
> - v3（2026-12-04）：依据深度融合访谈确认 8 项升级决策：① 单一主工作区全面融合；② 独立 Rust 服务端 `kb-server` + 双模连接（远程服务器带离线缓存 / 本地直连）；③ 按六区角色分级读写与 Craft 块编辑回归；④ 服务端内建 Agent 执行器 + App 内可视化两阶段审批与扩写；⑤ Mac 端侧 Ego Browser + 服务端入库双通道协同采集；⑥ Craft 原生重组件全量接管知识库数据。

---

## 一、v3 核心架构决策（ADR 汇总）

| # | 决策维度 | 已确认方案 | 核心收益与边界约束 |
| --- | --- | --- | --- |
| 1 | 单一主工作区融合 | 移除「Craft SQLite 空间 vs Blog-Notes」的双轨割裂外壳。应用启动并挂载知识库后默认直入 Blog-Notes 主工作区，通过 `vaultWorkspaceBridge` 将六区数据投影驱动原有 Craft 原生组件（卡片墙、日历、任务、标签、模板、检查器） | 保持 1:1 macOS 原生质感的同时，使原有重交互界面完全服务于个人知识库，不留任何「仅给一个入口」的临时感 |
| 2 | 独立服务端 `kb-server` 与 SSOT | Blog-Notes 仓库托管在服务器上（六区 Markdown + `validate_kb.py` 仍为 SSOT）。新增独立二进制 `kb-server` 提供 Axum HTTP REST、SSE 实时事件流、资源协议、Remote MCP 与可选 Git 自动同步（`pull/commit/push`） | 任何终端与外部 Agent 均可接入同一知识库；Mac App 带本地缓存支持离线浏览与断网续看 |
| 3 | 双模透明客户端 | Mac App 统一面向知识库 API 协议工作，支持在设置中切换「远程 `kb-server` 模式（HTTP + SSE + 本地缓存）」与「本地直连模式（Tauri IPC）」 | 服务器部署与本地开发调试使用完全一致的数据契约 |
| 4 | 按六区角色分级读写 | **原生创作区**（`30_Me/*`、`40_Content/ideas/*`、`40_Content/drafts/*`）默认开启正文编辑器写回 Markdown；**默认保护区**（`00_Inbox/*`、`10_Sources/*`、`20_Knowledge/*`、`40_Content/published/*`）默认只读防误触，提供「解锁微调正文」开关；`90_System/catalog.md` 永久只读 | 创作区获得丝滑的写作体验，沉淀区兼顾防误触与随手微调；所有正文写入仅替换分割线后正文并自动更新 `updated`，YAML Frontmatter 零损保留，且走 `validate_kb.py` 回滚门禁 |
| 5 | 内建 Agent 执行器与原生审批流 | 服务端内置 `vault/agent.rs`（支持 OpenAI/Anthropic 兼容 API 与可选 `claude`/`codex` CLI），直接读取库内 `SKILL.md`、`catalog.md` 与 `30_Me/profile/*`。不再仅靠「复制 Prompt」，而是在 Mac App 内直接发起与审批 | `inbox-triage` Phase 1 生成结构化精读建议单 → App 内审批卡片编辑/确认 → 服务端 Phase 2 原子移动归档 + 提炼常青卡 + 挂 MOC + 校验 |
| 6 | 一键扩写双平台内容包 | 选中 `40_Content/ideas/*` 选题或知识金矿，由服务端读取关联知识卡、`10_Sources` 与 `30_Me/profile/{个人档案,写作风格与平台规范}.md`，直接生成 `40_Content/drafts/YYYY-MM-DD-<选题>/{wechat.md,xhs.md,assets/}` | 从选题到公众号长文 + 小红书卡片结构一次成型并即时入库校验 |
| 7 | 双通道协同采集 | Mac App 可调用本机 `ego-browser` 提取公众号/X（复用本地 X 登录态、遇微信验证码交互完成），并将结构化提取包上传服务端统一入库；服务端也提供 `/api/v1/kb/capture` 支持直传 URL/闪念入库 | 兼具本机登录态可靠性与服务端 API 随时投喂能力 |
| 8 | Craft 原生视图全量接管 | 主工作区视图直接映射 Blog-Notes：`主编台`（待审批/金矿/选题/待发布/停滞队列与健康条）、`全部文档卡片墙`（六区筛选与网格视图）、`时间线日历`（按创建/更新/发布日期浏览）、`任务与队列`（库内待办 Checkbox + 主编待办）、`层级标签`（支持 Pin 置顶）、`模板库`（映射 `90_System/templates`）、`探索视图`（不设 30 篇门槛，随时可用） | 六区流转、日历复盘、标签组织与写作检验统一在一个原生界面中完成 |

---

## 二、系统拓扑与数据流（服务端 + Mac 客户端）

```mermaid
flowchart LR
  subgraph Server["Linux 服务器（kb-server + Blog-Notes SSOT）"]
    Repo["Blog-Notes Git 仓库\n六区 Markdown · assets · validate_kb.py"]
    VaultCore["Rust 知识库核心 (src-tauri/src/vault/)\nindex · links · graph · health · writer · agent"]
    ServerHttp["Axum HTTP + SSE + Remote MCP\n/api/v1/kb/* · /mcp · /sse"]
    GitSync["Git 同步器\npull --rebase · commit · push"]
  end

  subgraph Mac["XT_Carft Mac 客户端 (Tauri v2 + React 19)"]
    UI["Craft 原生融合主界面\nSidebar · 主编台 · 卡片墙 · 日历 · 任务 · 标签 · 模板 · 编辑器 · 四合一检查器"]
    Client["双模客户端层 (src/lib/vault.ts)\nRemote HTTP/SSE (+ 本地离线缓存) | Local IPC"]
    Ego["本机 Ego Browser 采集通道\n复用 X 登录态 & 微信验证交互"]
  end

  Repo <--> VaultCore
  VaultCore <--> ServerHttp
  VaultCore <--> GitSync
  ServerHttp <-->|"HTTPS + Bearer Token + SSE"| Client
  Client <--> UI
  Ego -->|"提取结果 / 链接提交"| Client
```

---

## 三、服务端 `kb-server` 部署与 HTTP / SSE 契约

### 3.1 独立二进制与部署形态

- 二进制入口：`src-tauri/src/bin/kb_server.rs`（Cargo `[[bin]] name = "kb-server"`）。
- 启动配置环境变量：
  - `KB_VAULT_ROOT`：Blog-Notes 仓库路径（默认 `/data/Blog-Notes` 或通过命令行参数 `--vault` 指定）。
  - `KB_LISTEN_ADDR`：监听地址（默认 `0.0.0.0:27125`）。
  - `KB_API_TOKEN`：Bearer 鉴权令牌（未显式指定时自动生成并写入配置文件）。
  - `KB_PYTHON_BIN`：校验脚本使用的 Python 3 路径（默认 `python3`）。
  - `KB_GIT_AUTO_SYNC`：是否启用定时/写后 Git 同步（默认 `false`）。
- 提供标准容器化与进程托管模板：`deploy/Dockerfile`、`deploy/docker-compose.yml`、`deploy/kb-server.service`。

### 3.2 `/api/v1/kb/*` 统一接口契约

所有请求携带 `Authorization: Bearer <token>`（SSE EventSource 或资源图片支持 `?token=<token>`）。

| 方法与路径 | 用途 | 关键输入 / 返回 |
| --- | --- | --- |
| `GET /api/v1/kb/status` | 服务端运行与挂载状态 | 返回 `mounted`、`vaultId`、`gitEnabled`、`validatorAvailable`、`agentConfigured` |
| `GET /api/v1/kb/snapshot` | 全库只读快照 | 返回 `VaultSnapshotDto`（含 notes、edges、packages、queues、trend、health） |
| `GET /api/v1/kb/notes/detail?noteId=...` | 单篇正文与解析结果 | 返回 `VaultDetail`（原始 body、TipTap blocks、references、outline、backlinks、package、contentHash） |
| `GET /api/v1/kb/health?refresh=true` | 校验健康度 | 返回 `VaultHealthDto`（运行 `validate_kb.py --json`） |
| `GET /api/v1/kb/search?q=...&limit=30` | 全文子串检索 | 返回 `VaultSearchHit[]` |
| `POST /api/v1/kb/notes/frontmatter` | 外科式元数据写回 | `{ noteId, expectedHash, status?, tags?, summary? }` → 返回更新后 `VaultDetail` |
| `POST /api/v1/kb/notes/body` | 分级正文写回 | `{ noteId, expectedHash, body }` → 保留 Frontmatter、自动更新 `updated`、校验回滚门禁 |
| `POST /api/v1/kb/notes/derive` | 派生观点 / 选题 | `{ kind, title, summary, tags, relatedNoteIds, angle?, platforms? }` |
| `POST /api/v1/kb/packages/draft` | 创建双平台草稿包 | `{ title, summary, tags, angle, relatedNoteIds, wechatBody?, xhsBody? }` |
| `POST /api/v1/kb/packages/publish` | 登记发布并迁移目录 | `{ packageKey, expectedHashes, publishedAt, publishedUrl }` |
| `POST /api/v1/kb/capture` | 快采入库（URL/闪念/提取包） | `{ input, extraTags?, force?, extractedNote? }` |
| `POST /api/v1/kb/agent/triage-propose` | `inbox-triage` Phase 1 只读精读提案 | `{ noteIds?: string[] }` → 返回 `InboxTriageProposalDto[]` |
| `POST /api/v1/kb/agent/triage-execute` | `inbox-triage` Phase 2 批准执行 | `{ decisions: TriageApproveDecision[] }` → 移动、升级 Frontmatter、生成常青卡与 MOC 回链、校验 |
| `POST /api/v1/kb/agent/expand-idea` | 选题一键扩写内容包 | `{ ideaNoteId }` → 返回新生成包路径与 `wechat.md` / `xhs.md` |
| `GET /api/v1/kb/agent/config` & `POST` | 查询与保存服务端 AI 配置 | `provider`（`openai-compatible` / `anthropic` / `cli`）、`apiBaseUrl`、`apiKey`（响应脱敏）、`model`、`cliCommand`、`autoGitSync` |
| `POST /api/v1/kb/git/sync` | 触发 Git 同步 | `{ action: "pull" \| "sync" }` |
| `GET /api/v1/kb/assets/{*path}` | 静态图片/PDF 安全加载 | `canonicalize()` 路径牢笼，禁止逃逸仓库根目录 |
| `GET /api/v1/kb/events` | SSE 实时事件流 | 广播 `vault:changed`、`vault:capture-progress`、`vault:capture-finished` |

---

## 四、六区分级读写与写回事务规范

### 4.1 六区读写权限矩阵

| 区域 | 默认状态 | 用户正文编辑方式 | 写回校验与保护 |
| --- | --- | --- | --- |
| `30_Me/*`（profile / thoughts / projects） | **默认可写** | 直接启用正文/块编辑器 | 携带 `expectedHash`；保留 YAML Frontmatter；自动设 `updated = today`；`validate_kb.py` 新增错误即回滚 |
| `40_Content/ideas/*` & `40_Content/drafts/*` | **默认可写** | 直接启用正文/块编辑器（支持公众号/小红书分段切换） | 同上 |
| `00_Inbox/*`、`10_Sources/*`、`20_Knowledge/*`、`40_Content/published/*` | **默认只读** | 顶部显式点击「解锁微调正文」后开启编辑，保存后自动恢复保护 | 同上；防止阅读误触破坏沉淀内容 |
| `90_System/catalog.md` | **永久只读** | 禁止编辑（由 `validate_kb.py` 自动维护） | 服务端与前端双重拦截 |

### 4.2 `update_body` 外科式正文写回

1. 校验 `expectedHash` 与磁盘字节 `sha256` 一致，不一致返回 `STALE` 并附最新 `note` 摘要。
2. 对原始文本调用 `index::split_header(text)`：
   - 有 Frontmatter 时，原封不动保留分隔线之前的所有 YAML 行（注释、顺序、引号、列表形态均不变），仅通过 `writer::edit` 更新 `updated: YYYY-MM-DD`。
   - 替换第二个 `---` 分隔线之后的正文为提交的新正文（规范化换行与结尾换行）。
3. 进入统一 `writer::transaction`：同目录 `.xtcraft-<uuid>.tmp` 写入并 `sync_all` + `rename` → 运行 `validate_kb.py --json` → 若新增 error（如误写断链），立即原子回滚至原字节并恢复 `catalog.md`，返回 `VALIDATION_REJECTED` 附新增 `issues`。

---

## 五、服务端内建 Agent 闭环（`inbox-triage` 两阶段审批 & 内容扩写）

### 5.1 `inbox-triage` Phase 1 → App 内审批 → Phase 2 执行

1. **Phase 1（严格只读）**：
   - 前端在主编台「待精读审批」队列或 `00_Inbox` 笔记右侧检查器点击「AI 精读提案」。
   - 服务端读取目标笔记全文、`90_System/catalog.md`、`20_Knowledge/moc/*` 与 `30_Me/profile/*`。
   - 调用配置的大模型（OpenAI/Anthropic 兼容 API 或 CLI；未配置密钥时使用本地规则保底输出结构化模板），返回 `InboxTriageProposalDto`：
     - `sourceNoteId`、`expectedHash`
     - `corePoints: string[]`（核心论点）
     - `engineeringDetails: string[]`（关键方法/工程细节）
     - `limitations: string[]`（局限与适用边界）
     - `relevance: string`（与个人档案的契合度）
     - `recommendedAction: "keep_source" | "distill_knowledge" | "archive" | "keep_inbox"`
     - `targetFolder`（如 `10_Sources/articles` / `10_Sources/media` / `10_Sources/books`）
     - `suggestedTitle`、`suggestedSummary`、`suggestedTags`、`suggestedStatus`（`seed` / `evergreen`）
     - `distillCards`: `[{ enabled, kind: "concept" | "playbook" | "case", title, summary, tags, mocId, bodyMarkdown }]`
     - `derivedOutput`: 可选 `{ enabled, kind: "thought" | "idea", title, summary, angle, platforms }`
2. **App 内审批卡片**：
   - 用户可在弹窗内逐项修改目标目录、标题、摘要、标签，勾选或取消拆解常青卡与衍生观点/选题。
3. **Phase 2（原子批处理入库）**：
   - 点击「批准并执行入库」，服务端 `writer::execute_triage_plan` 在单次事务中执行：
     1. 将 `00_Inbox/<file>.md` 升级为完整 7 字段 Frontmatter（`type: source`、`status`、`tags`、`summary`、`updated`）并移动到规范命名的 `10_Sources/.../YYYY-MM-DD-<标题>.md`（或 `90_System/archive/`）；
     2. 为勾选的常青卡生成 `20_Knowledge/{concepts,playbooks,cases}/<卡名>.md`（`sources` 指向新素材双链、`related` 指向对应 MOC），并向目标 MOC 文件正文追加 `- [[<卡名>]] — <summary>` 反向链接；
     3. 如勾选衍生观点/选题，一并创建 `30_Me/thoughts/...` 或 `40_Content/ideas/...`；
     4. 全量运行 `validate_kb.py --json` 刷新 `90_System/catalog.md`，若任一步产生新增错误则整批回滚。

### 5.2 选题一键扩写双平台内容包

- 输入：`ideaNoteId`。
- 服务端读取选题卡的 `angle`、`platforms`、`related` 关联知识卡、上游素材及 `30_Me/profile/{个人档案,写作风格与平台规范}.md`。
- 生成 `40_Content/drafts/YYYY-MM-DD-<选题>/` 下的 `wechat.md`（长文结构）与 `xhs.md`（分页卡片 + 短文案 + 话题标签）以及 `assets/` 目录，关联 `related: ["[[<选题stem>]]", "[[写作风格与平台规范]]"]`，走校验事务后在 App 内直接打开该内容包并展示「公众号长文 / 小红书图文 / 配图画廊」分段器。

---

## 六、前端全面融合映射（接管 Craft 原生视图）

| Craft 原生模块 | v3 在 Blog-Notes 融合工作区中的角色 |
| --- | --- |
| 启动与主界面入口 | 启动后默认挂载并直接进入 Blog-Notes 工作区（顶部保留「连接模式：远程服务器 / 本地知识库」状态徽章） |
| 左侧毛玻璃 `Sidebar` | 顶部展示 AI 知识库工作区工作台入口（主编台、全部文档、观点与产出、知识探索、时间线日历、任务与队列、层级标签、笔记模板），下方直接渲染六区目录树与实时健康状态 |
| `DocumentGridView`（卡片墙） | 直接展示六区知识库文档卡片（含分区徽章、成熟度状态、`summary`、标签与更新时间），支持按六区/状态/来源/产出筛选 |
| `CalendarView`（日历视图） | 按笔记 `created` / `updated` / `published_at` 聚合每日输入、沉淀与发布活动，点击任意日期可查看当天新增素材与产出 |
| `TasksView`（任务聚合） | 上半部展示主编台待决策动作（待精读审批、待转化金矿、待开写选题、待发布登记、长期停滞），下半部聚合全库 Markdown `- [ ]` 待办任务并支持直达原文 |
| `TagsView`（层级标签） | 基于 `vault.tagTree` 构建多级层级标签树，支持 Pin 置顶高频领域标签与点击按标签过滤卡片 |
| `TemplatesView`（模板库） | 读取展示 `90_System/templates/tpl-*.md` 规范模板，支持一键基于模板新建观点/选题/草稿 |
| `VaultReader` + 右侧 `Inspector` | 中央按六区策略提供「默认可写 / 解锁微调」正文编辑器 + 只读 Craft 渲染；右侧整合「元数据 / 血缘与反链 / AI 编排 / 工具与导出」四合一检查器 |
| `QuickSearchModal`（`⌘K`） | 跨本地直连与远程 `kb-server` 执行全文与标题/标签/摘要极速检索 |

---

## 七、分期与验收门禁

1. **Rust 编译与二进制检查**：`cargo check --manifest-path src-tauri/Cargo.toml --bins` 通过（同时覆盖 `xt-craft` 与独立服务端 `kb-server`）。
2. **Rust 集成测试**（`cargo test --manifest-path src-tauri/Cargo.toml`）：
   - 覆盖 fixture 9 篇笔记索引与契约测试；
   - 覆盖 `update_body` 正文写回、Frontmatter 保留与新增断链自动回滚；
   - 覆盖 `inbox-triage` Phase 1 提案与 Phase 2 批准入库（移动素材 + 拆解常青卡 + MOC 回链 + 刷新 catalog）；
   - 覆盖 `expand_idea_to_package` 生成 `40_Content/drafts` 双平台草稿包；
   - 覆盖 `kb-server` HTTP API Bearer Token 鉴权、快照查询与写接口。
3. **前端验证**：`npm run typecheck`、`npm run test:unit`、`npm run build` 全部通过。
