# XT_Carft × Blog-Notes 主编台设计方案（v2）

> **核心定位**：`Blog-Notes`（`/Users/axiaotuo/AIProjects/Blog-Notes`）是一个由多 Agent 维护的 Obsidian 知识库，Markdown 文件是**唯一事实源（SSOT）**。XT_Carft 为它新增一个原生 macOS 质感的**「主编台（Editorial Desk）」**：Agent 是编辑部，人是主编。主编台不替 Agent 干活，只负责让人一眼看清**库存有多少、哪些能变成稿子、下一步该谁干什么**，并把只能由人拍板的决定收拢到一处，最终推动「囤积 → 产出（公众号 / 小红书）」的闭环。
>
> **修订记录**
> - v1：四大视图驾驶舱方案。
> - v2（2026-12-03）：依据架构审阅修订，并确认三项决策：① `validate_kb.py` 新增 `--json`；② 首屏改为「主编队列」；③ Vault 笔记进入现有 TabBar。同时补齐并发安全、写回规格、子进程环境、资源协议、渲染复用与分期交付。

---

## 一、核心架构决策（ADR 汇总）

| # | 决策维度 | 已确认方案 | 核心收益与边界约束 |
| --- | --- | --- | --- |
| 1 | 数据源与界面共存 | `Blog-Notes` 文件为唯一事实源；XT_Carft 原有 SQLite 空间**完整保留**。前端用可辨识联合 `activeSurface` 区分「Craft 空间」与「Vault」，**不把 Vault 塞进 SQLite 的 `spaces` 列表** | 不破坏 `fetch-wechat-article`、`x-tweet-archiver`、`inbox-triage`、`kb-curator` 与 Obsidian-Git；不污染现有 tabs、回收站、任务、搜索中基于 `spaceId` 的逻辑 |
| 2 | 单一结构 Profile | v1 只支持「Blog-Notes 六区结构」。判定依据：根目录下存在 `90_System/scripts/validate_kb.py`。首次启动自动检测默认路径并挂载；允许重新绑定路径，**不支持挂载任意目录**（以后再说，YAGNI） | 四大视图依赖六区语义，通用挂载会让视图失效 |
| 3 | 读写边界 | 正文**永远只读**。写操作只覆盖**天然只能由人来做的决定**：①改元数据（`status` / `tags` / `summary`）；②记观点、立选题；③快采入库；④发布登记。Rust 是唯一写入方 | 块编辑器的有损往返被挡在门外，Git diff 保持干净；不和 Agent 抢活 |
| 4 | 规则单一事实源 | **Rust 负责索引**（解析、双链、图谱、搜索，用于展示）；**`validate_kb.py --json` 负责裁决**（健康度、断链、孤岛、字段合法性）。Rust 不再重写任何校验规则，并用契约测试锁住两边的双链解析结果 | 杜绝规则在两份实现之间漂移 |
| 5 | 并发安全 | 所有写命令携带读取时的 `expectedHash`；写前比对，不一致返回 `STALE`。写入采用同目录临时文件加 `rename`，保证原子性 | Obsidian-Git 每 5 分钟自动 pull/commit，Agent 也随时可能在写，不能覆盖他人修改 |
| 6 | 首屏 = 主编队列 | 总览页的主角是**待决策队列**（待精读审批 / 待转化金矿 / 待开写选题 / 待发布登记 / 长期停滞），漏斗与成熟度降为第二层信息，并补充「输入/输出比」趋势 | 直接回答「下一步做什么」，而不只是「现在有多少」 |
| 7 | 阅读渲染复用 Craft | 正文经 `markdown.rs::parse_markdown_to_blocks` 转成 TipTap JSON，再由只读 TipTap（`editable: false`）加上现有 Craft 扩展渲染。**不引入 react-markdown 等第二套渲染栈** | 零新依赖，天然 1:1 Craft 质感 |
| 8 | Vault 笔记进 TabBar | 现有 TabBar 中 Craft 页面与 Vault 笔记、视图可以并存；Vault 标签显示只读角标；点击标签自动切换 `activeSurface`；参与 `⌘[` / `⌘]` 导航历史 | 阅读与写作可以来回切换，不打断心流 |
| 9 | 外部进程环境 | 启动时解析登录 shell 的 PATH 并缓存，子进程显式注入该 PATH，`cwd` 设为库根目录；采集任务异步执行、流式回传进度、可取消 | 从 Dock 启动时也能找到 `node`（`/opt/homebrew/bin`）与 `ego-browser`（`~/.local/bin`） |
| 10 | 分期交付 | 一期「主编台」→ 二期「产出闭环」→ 三期「探索视图」（见 §七） | 当前库只有 9 篇，图谱类视图要等内容量足够才有信息量 |

---

## 二、系统分层与数据流

```mermaid
flowchart LR
  subgraph Vault["Blog-Notes 本地仓库 (SSOT)"]
    MD["六区 Markdown 笔记"]
    Assets["本地配图\n90_System/assets · 包内 assets"]
    Validator["validate_kb.py\n--check --json"]
    Capture["采集脚本\n.agents/skills/*/scripts/*.mjs"]
  end

  subgraph Rust["XT_Carft Rust 后端 (src-tauri/src/vault/)"]
    Watcher["指纹轮询 watcher\n2s · 去抖 · 忽略自写"]
    Indexer["索引与图计算\nFrontmatter · 双链 · 血缘 · 金矿 · 队列"]
    Health["裁决适配器\n调用并解析 --json"]
    Writer["事务化写回\nexpectedHash · 原子写 · 回滚"]
    Runner["子进程执行器\n登录 shell PATH · 异步 · 可取消"]
    Proto["vault:// 资源协议\ncanonicalize 路径牢笼"]
  end

  subgraph UI["XT_Carft React 前端"]
    Desk["主编台\n队列 · 健康度 · 趋势 · 快采"]
    Reader["只读 Craft 阅读页\n+ Inspector 血缘栏"]
    Studio["观点与产出看板"]
    Explore["探索视图（三期）"]
  end

  MD --> Indexer
  Watcher -->|"变更集"| Indexer
  Indexer -->|"vault:changed"| UI
  Health --> Validator
  Writer -->|"写后裁决"| Health
  Writer --> MD
  Runner --> Capture
  Capture --> MD
  Runner -->|"vault:capture-progress"| Desk
  Assets --> Proto -->|"img src=vault://"| Reader
  UI <-->|"Tauri IPC invoke"| Indexer
  UI <-->|"invoke"| Writer
```

**数据流约束**

- **读路径**：watcher 发现变更后，增量重解析变化的文件，全量重算图与队列（成本很低），再去抖调用一次 `validate_kb.py --check --json`（只读，不写 catalog），合并结果后广播 `vault:changed`。
- **写路径**：所有写入经过 Writer 事务（§4.5）。写后不加 `--check` 运行校验脚本，按库规则刷新 `90_System/catalog.md`。
- **采集路径**：采集脚本会**自己**运行校验脚本，XT 不再重复运行，只等 watcher 感知变更后重新索引。

---

## 三、Blog-Notes 侧唯一的代码改动：`validate_kb.py --json`

> 这是本方案对 `Blog-Notes` 唯一的代码侵入，已获确认。**默认的文本输出与退出码完全不变**，现有 Agent 与采集脚本零感知。

### 3.1 命令行契约

```bash
python3 90_System/scripts/validate_kb.py --check --json   # 只读裁决（XT 读路径使用）
python3 90_System/scripts/validate_kb.py --json           # 校验并刷新 catalog（XT 写路径使用）
python3 90_System/scripts/validate_kb.py --check --json --root <dir>   # 契约测试针对 fixture 使用
```

- `--json` 打开后，stdout **只输出一个 JSON 对象**，人类可读文本不再打印到 stdout（可以改打到 stderr）。
- 退出码语义不变：有 error 返回 `1`，否则返回 `0`。

### 3.2 输出结构（`schemaVersion: 1`）

```json
{
  "schemaVersion": 1,
  "mode": "check-only",
  "ok": true,
  "counts": { "notes": 9, "errors": 0, "warnings": 0 },
  "issues": [
    {
      "severity": "error",
      "code": "LINK",
      "path": "20_Knowledge/concepts/xxx.md",
      "message": "Broken wikilink '[[不存在]]' in 20_Knowledge/concepts/xxx.md"
    }
  ],
  "links": {
    "20_Knowledge/concepts/多Agent编排器生产架构设计.md": [
      "10_Sources/media/2026-12-02-ErwinWu000-从零构建多Agent编排器-Part2.md",
      "20_Knowledge/moc/知识库总览-MOC.md"
    ]
  }
}
```

- `code` 取值与现有文本前缀一一对应：`DIR` | `PATH` | `NAME` | `YAML` | `LINK` | `ORPHAN`。
- `path` 是问题所在笔记的相对路径；目录级问题允许为 `null`。
- `links` 是每篇笔记**解析成功**的目标路径列表（即 `NoteInfo.resolved_targets`），**只用于契约测试**，XT 运行时不依赖它。

### 3.3 实现要点

- 新增一个 `Issue` 数据类，把现有 `errors.append(f"[CODE] …")` 改为 `add_issue(code, path, message, severity)`。文本模式下按原格式打印，保证输出逐字一致。
- 改动控制在约 30 行以内；改完后在当前库上执行 `--check` 与 `--check --json`，确认两种模式的结论一致。

> [!NOTE]
> 建议同步修正（可选，需单独确认）：[00_Home.md](file:///Users/axiaotuo/AIProjects/Blog-Notes/00_Home.md) 中的采集脚本路径写的是 `90_System/scripts/*.mjs`，实际位于 `.agents/skills/*/scripts/`，已经过时。

---

## 四、Rust 后端规格（`src-tauri/src/vault/`）

按职责拆成子模块，避免再出现一个几千行的 `db.rs`：

| 模块 | 职责 |
| --- | --- |
| `vault/mod.rs` | `VaultManagerState`、配置读写、对外 IPC 命令 |
| `vault/index.rs` | 目录扫描、Frontmatter 只读解析、正文统计、快照组装 |
| `vault/links.rs` | 剥离代码块、提取双链、按与校验脚本相同的顺序解析目标 |
| `vault/graph.rs` | 按分区分类的边、金矿判定、队列计算、趋势统计 |
| `vault/health.rs` | 调用 `validate_kb.py --json` 并反序列化；缓存最近一次结果 |
| `vault/writer.rs` | Frontmatter 外科式写回、模板派生、事务（哈希比对、原子写、回滚） |
| `vault/runner.rs` | 登录 shell PATH 解析、采集子进程、输出分类、取消 |
| `vault/watcher.rs` | 2s 指纹轮询、去抖合并、忽略自写 |
| `vault/protocol.rs` | `vault://` 自定义 URI 协议与路径牢笼 |
| `vault/external.rs` | 外部编辑器检测与调起 |

**依赖约束**：不引入 YAML 序列化库，也不引入 `notify`。只新增 `sha2`（内容哈希）与 `urlencoding`（Obsidian URI），可以用自写实现替代时优先不加。

### 4.1 核心数据模型（DTO）

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MountedVaultConfig {
    pub id: String,            // "vault-blog-notes"
    pub name: String,          // "Blog-Notes"
    pub root_path: String,     // 默认 "/Users/axiaotuo/AIProjects/Blog-Notes"
    pub obsidian_vault_name: String, // Obsidian URI 用，默认取目录名
    pub stale_days: u32,       // 「长期停滞」阈值，默认 14
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultNoteSummaryDto {
    pub id: String,                  // 规范化相对路径，即 rel_path
    pub stem: String,                // 双链唯一名
    pub zone: String,                // "00_Inbox" | "10_Sources" | ... | "90_System" | "root"
    pub sub_zone: String,            // "concepts" | "media" | "ideas" | "drafts" ...
    pub role: NoteRole,              // Content | Context（见 4.3）
    pub title: String,
    pub note_type: String,
    pub status: String,
    pub tags: Vec<String>,
    pub summary: String,             // 为空时为正文首段截断
    pub summary_is_fallback: bool,   // true 时 UI 标「缺摘要」
    pub created: String,
    pub updated: String,
    pub aliases: Vec<String>,
    pub raw_sources: Vec<String>,    // Frontmatter 原文，保留未解析的
    pub raw_related: Vec<String>,
    pub outgoing: Vec<String>,       // 已解析出链（Frontmatter + 正文去重）
    pub incoming: Vec<String>,       // 反向链接
    pub platforms: Vec<String>,
    pub angle: Option<String>,
    pub published_at: Option<String>,
    pub published_url: Option<String>,
    pub package_key: Option<String>, // "40_Content/drafts/2026-12-03-选题"
    pub char_count: usize,           // 正文字数：CJK 按字计，拉丁词按词计，不含 Frontmatter 与代码块
    pub is_untapped_goldmine: bool,  // 展示概念，非校验规则，Rust 自行计算
    pub content_hash: String,        // sha256(全文字节)，写命令的 expectedHash
    pub mtime_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NoteRole { Content, Context }
```

**明确移除**：v1 中的 `is_orphan_knowledge`、`broken_links` 这类**裁决字段**。它们改由 `VaultHealthDto` 按 `path` 映射给出，Rust 不自行判定。

```rust
pub struct VaultHealthDto {
    pub ok: bool,
    pub error_count: usize,
    pub warning_count: usize,
    pub issues: Vec<VaultIssueDto>,      // 来自 --json 的 issues
    pub ran_at: i64,
    pub duration_ms: u64,
    pub validator_available: bool,       // python3 或脚本缺失时为 false，UI 显示「无法校验」
}

pub struct EditorialQueuesDto {          // 见 §5.3 的判定规则
    pub inbox_pending: Vec<QueueItemDto>,
    pub untapped_goldmines: Vec<QueueItemDto>,
    pub ideas_to_draft: Vec<QueueItemDto>,
    pub packages_to_publish: Vec<QueueItemDto>,
    pub stale_seeds: Vec<QueueItemDto>,
}

pub struct VaultTrendPointDto {          // 按月统计，最近 12 个月
    pub month: String,                   // "2026-12"
    pub sources_added: u32,              // 10_Sources + 00_Inbox 的 created
    pub knowledge_added: u32,            // 20_Knowledge 内容卡的 created
    pub thoughts_added: u32,
    pub published: u32,                  // published_at
}

pub struct ContentPackageDto {
    pub key: String,                     // 包目录相对路径
    pub stage: String,                   // "drafts" | "published"
    pub date: String,
    pub topic: String,
    pub wechat: Option<String>,          // note id
    pub xhs: Option<String>,
    pub assets: Vec<String>,
    pub idea: Option<String>,            // 关联的 40_Content/ideas 卡
}

pub struct VaultSnapshotDto {
    pub vault: MountedVaultConfig,
    pub notes: Vec<VaultNoteSummaryDto>,
    pub edges: Vec<VaultGraphEdgeDto>,
    pub packages: Vec<ContentPackageDto>,
    pub zone_counts: Vec<ZoneCountDto>,  // 含 seed / evergreen 分布
    pub tag_tree: Vec<TagNodeDto>,
    pub queues: EditorialQueuesDto,
    pub trend: Vec<VaultTrendPointDto>,
    pub health: VaultHealthDto,
    pub generated_at: i64,
}
```

### 4.2 双链解析（与校验脚本保持同一顺序）

1. 先剥离 fenced code（```` ``` ```` 与 `~~~`）和行内代码，再匹配 `!?\[\[([^\[\]\n]+)\]\]`。
2. 去掉 `|别名` 和 `#章节` 得到目标；只有 `#章节` 的内部锚点直接忽略。
3. 按以下顺序解析，与 `validate_kb.py` 完全一致：**完整相对路径** → **stem** → **文件名** → **相对当前笔记所在目录**（例如包内的 `assets/cover.png`）。
4. Frontmatter 中 `sources` / `related` 的 `"[[...]]"` 走同样的流程；出链做去重。
5. 解析失败的目标**只保留在 `raw_*` 字段里**，是否算断链由健康度裁决。

### 4.3 节点角色与边分类（按「源分区 → 目标分区」，不看字段名）

**Context 节点**：`30_Me/profile/*`、`20_Knowledge/moc/*`、`00_Home.md`、`90_System/catalog.md`。它们默认不参与血缘流和主题图谱，也不计入「来源 / 衍生」数；MOC 仅作为分组依据。原因是 `tpl-wechat` 和 `tpl-xhs` 默认都链接 `[[写作风格与平台规范]]`，每张知识卡又都链接 MOC，不排除的话这几个节点会成为所有边的汇聚中心。

| 边类型 | 判定 |
| --- | --- |
| `source_to_knowledge` | `20_Knowledge/{concepts,playbooks,cases}` 与 `10_Sources/*` 之间存在链接（任一方向）；方向统一记为 素材 → 知识 |
| `knowledge_to_output` | `30_Me/thoughts`、`40_Content/*` 链接到 `20_Knowledge` 内容卡；方向记为 知识 → 产出 |
| `source_to_output` | 产出直接链接素材（跳过了知识层，单独标出） |
| `moc_membership` | MOC 与内容卡之间的链接（只用于分组，不画进血缘流） |
| `peer_reference` | 同一分区内互相链接 |

**金矿判定**：`20_Knowledge/{concepts,playbooks,cases}` 中的笔记，`knowledge_to_output` 入边数为 0，并且 `status != archived`。

### 4.4 Frontmatter 外科式写回规格

**输入**：原文件字节、待改字段（`status?` / `tags?` / `summary?`），`updated` 自动设为当天日期。

1. **定位**：文件必须以 `---\n` 开头，取到第一个独立的 `---` 行为止作为头部；找不到时拒绝写入（返回 `NO_FRONTMATTER`）。分隔线之后的字节一律原样保留。
2. **按行定位 key 块**：顶层 `key:` 行，加上它后面所有缩进行或 `  - ` 列表项，构成这个 key 的块。
3. **只替换目标 key 块**，其他 key 的行（包括顺序、引号、注释、`"[[...]]"`）一个字节都不改。
4. **跟随原有风格**：
   - `tags`：原来是块列表就写块列表（`  - a`），原来是行内写法就写 `[a, b]`；key 不存在时使用块列表，并插在 `summary` 之前。
   - `summary`：原来带双引号就保持双引号，内部 `"` 转义为 `\"`；原来没有引号，且新值不含 `: `、`#`、前导引号时保持无引号，否则加双引号。
   - 保持原有的换行符（LF 或 CRLF）。
5. **输出子集约束**：生成的内容必须能被 `validate_kb.py` 自带的 `parse_frontmatter` 正确解析，即只使用标量、行内列表、块列表三种形态。
6. **前端预校验**（Rust 侧再做一次）：
   - 非 `00_Inbox` 笔记的 `tags` 不能为空、`summary` 不能为空。
   - `status` 的可选值按分区收窄：`00_Inbox` 只能是 `inbox`；正式分区为 `seed` / `evergreen` / `archived`。

### 4.5 写事务（所有写命令共用）

```text
1. 预校验入参                                   → 失败返回 INVALID_INPUT
2. 读取当前字节并计算哈希，与 expectedHash 比对 → 不一致返回 STALE（附最新 note 摘要）
3. 取基线 issues：最近一次健康度结果（过期超过 5s 则先跑一次 --check --json）
4. 生成新字节，写入同目录临时文件 .xtcraft-<uuid>.tmp，fsync 后 rename 覆盖原文件
5. 记录自写指纹（watcher 据此忽略这次变更）
6. 运行 validate_kb.py --json（会刷新 catalog）
7. 计算新增 error = after.errors − baseline.errors（按 code+path+message 比较）
   ├─ 无新增 → 返回 OK（附新健康度）
   └─ 有新增 → 用原字节回滚（同样走原子写），再运行一次 --json 恢复 catalog，
               返回 VALIDATION_REJECTED（附新增 issues）
```

> [!IMPORTANT]
> 回滚**只看这次写入新增的错误**。如果库本身就因为 Agent 写到一半而处于错误状态，用户这次合法的修改不应被连带回滚。

### 4.6 采集执行器（二期）

**环境**

- 启动时在后台执行一次 `/bin/zsh -lic 'printf %s "$PATH"'`，超时 3 秒，结果缓存为 `login_path`。失败时回退为 `/opt/homebrew/bin:/usr/local/bin:~/.local/bin:/usr/bin:/bin`。
- 设置页可以手动覆盖 `node`、`python3`、`ego-browser` 的路径。
- 子进程统一设置 `cwd = root_path`、`PATH = login_path`，并使用 `Command` 参数数组传参，不拼接 shell 字符串。

**路由**（脚本路径写全）

| 输入 | 命令 |
| --- | --- |
| 包含 `mp.weixin.qq.com` | `node .agents/skills/fetch-wechat-article/scripts/fetch-wechat-article.mjs <url> [--tags ...] [--force]` |
| 包含 `x.com` / `twitter.com` | `node .agents/skills/x-tweet-archiver/scripts/archive.mjs <url> [--tags ...] [--force]` |
| 其他文本 | 由 Rust 按 `tpl-inbox.md` 生成 `00_Inbox/YYYY-MM-DD-<标题>.md`，走 §4.5 写事务 |

**结果分类**（解析退出码和 stdout）

| 条件 | 结果 | UI 行为 |
| --- | --- | --- |
| `exit 0` 且 stdout 含「已存在」 | `DUPLICATE`（附已有路径） | 提示已存在，提供「打开」和「强制重抓」（`--force`） |
| `exit 0` | `CREATED`（解析新文件路径） | 成功提示，并新开标签打开该笔记 |
| `exit 2` | `VERIFICATION_REQUIRED` | 原样展示脚本提示，引导用户去 Ego Browser 完成验证后重试，**绝不绕过** |
| 其他 | `FAILED`（附 stderr 末尾 20 行） | 错误详情可折叠展开 |

**执行方式**

- 异步执行：`quick_capture_to_inbox` 立即返回 `jobId`，进度逐行通过 `vault:capture-progress` 推送，`cancel_vault_capture(jobId)` 向子进程发送 SIGTERM。
- 同一时间只允许一个采集任务运行。
- 脚本自己已经跑过校验，XT **不再重复运行**。

**闪念文本生成规则**

- 标题取首行前 30 个字。文件名过滤 `/ \ # | [ ] ^ : * ? " < >`，并压缩空白。
- stem 与全库重复时追加 `-2`、`-3`……（校验脚本要求 stem 唯一）。
- 正文写入「原始内容 / 灵感记录」小节，`summary` 留空（`00_Inbox` 允许为空）。

### 4.7 `vault://` 资源协议

- 使用 `register_asynchronous_uri_scheme_protocol("vault", …)` 注册；前端写法为 `<img src="vault://localhost/<url-encoded rel path>">`。
- 路径牢笼：拼接路径后 `canonicalize()`，必须 `starts_with(canonical_root)`，以此防住 `..` 和符号链接逃逸。
- 只放行图片和 PDF 的扩展名白名单，并正确设置 `Content-Type` 与缓存头。
- 取代 v1 的 `read_vault_asset` IPC（经 IPC 传字节对大图很慢）。

### 4.8 外部打开

- `list_external_editors` 启动时检测 `/Applications` 与 `~/Applications`：Obsidian、Antigravity IDE、Visual Studio Code、Cursor（当前本机未安装，会自动隐藏），Finder 始终可用。
- 调起方式（均使用 `Command::new("open").args([...])`）：
  - Obsidian：`open "obsidian://open?vault=<urlencoded name>&file=<urlencoded rel path>"`
  - IDE：`open -a "<App Name>" <abs path>`
  - Finder：`open -R <abs path>`

### 4.9 Watcher

- 每 2 秒轮询白名单分区与根目录 `.md` 的 `(rel_path, mtime_ns, len)` 指纹；忽略 `.git`、`.obsidian`、`.agents`、`.claude` 以及 `.xtcraft-*.tmp`。
- **去抖合并**：检测到变化后再等 800ms，期间不再有新变化才处理，这样 Obsidian-Git 一次 merge 带来的批量变更只触发一次重算。
- **忽略自写**：变更文件的哈希与 §4.5 记录的自写指纹相同时，跳过健康度重算（索引照常更新）。
- 窗口失焦超过 5 分钟后降频为每 10 秒一次，重新聚焦时立即全量比对一次。
- 对外文案统一使用「秒级同步」。

### 4.10 Tauri IPC 接口契约

| 命令 | 入参 | 职责与护栏 | 期 |
| --- | --- | --- | --- |
| `get_mounted_vaults` | 无 | 读取 `vaults_config.json`；首次启动检测默认路径与 Profile，自动挂载 | 一 |
| `mount_local_vault` | `{ rootPath }` | 校验 Profile（§ADR-2）后重新绑定路径，返回首帧快照 | 一 |
| `unmount_local_vault` | `{ vaultId }` | 只移除配置，**绝不删除磁盘文件** | 一 |
| `get_vault_snapshot` | `{ vaultId }` | 返回 `VaultSnapshotDto` | 一 |
| `get_vault_note_detail` | `{ vaultId, noteId }` | 返回原始正文、TipTap JSON（经 `markdown.rs` 转换）、大纲、带前后 60 字上下文的反链摘录、同包兄弟文件与配图清单、`contentHash` | 一 |
| `get_vault_health` | `{ vaultId, refresh? }` | 返回缓存结果；`refresh: true` 时立即运行 `--check --json` | 一 |
| `update_vault_frontmatter` | `{ vaultId, noteId, expectedHash, status?, tags?, summary? }` | §4.4 加 §4.5 | 一 |
| `search_vault` | `{ vaultId, query, limit? }` | 在内存中对 title / summary / tags / 正文做子串匹配（中文友好，不使用 FTS5），返回命中片段 | 一 |
| `list_external_editors` | 无 | §4.8 | 一 |
| `open_vault_path_external` | `{ vaultId, relPath, editorId }` | §4.8 | 一 |
| `create_vault_derived_note` | `{ vaultId, kind: "thought" \| "idea", title, summary, tags, relatedNoteIds, angle?, platforms? }` | 基于 `tpl-thought.md` / `tpl-idea.md` 渲染，`related` 写入 `"[[stem]]"`，走 §4.5 写事务 | 二 |
| `quick_capture_to_inbox` | `{ vaultId, input, extraTags?, force? }` | §4.6，返回 `{ jobId }` | 二 |
| `cancel_vault_capture` | `{ jobId }` | 终止采集子进程 | 二 |
| `mark_package_published` | `{ vaultId, packageKey, expectedHashes, publishedAt, publishedUrl }` | 见下方说明 | 二 |

**`mark_package_published` 的执行步骤**（全部在同一事务内完成）：

1. 校验 `40_Content/published/<同名>` 不存在。
2. 把包内每个 `.md` 改为 `type: published`、`status: evergreen`，写入 `published_at` / `published_url` 并更新 `updated`（按 §4.4 外科式写回）。
3. 把整个目录从 `drafts/` 重命名到 `published/`。
4. 运行校验；出现新增 error 时把目录和文件全部回滚。

**事件**：`vault:changed { vaultId, changedIds, healthChanged }`、`vault:capture-progress { jobId, line, stage }`、`vault:capture-finished { jobId, result }`。

---

## 五、前端规格

所有界面遵守 `XT_Carft/AGENTS.md`：

- 非文本区加 `select-none`，使用 1px 半透明边框。
- 弹簧动画统一为 `stiffness: 350, damping: 30`，类型检查零 `any`。
- 图标统一使用 `lucide-react`，**不使用 emoji 作为导航或状态图标**。
- Vault 徽章为纯色。

### 5.1 界面模型、状态与标签页

```ts
// src/types/vault.ts
export type AppSurface =
  | { kind: "space"; spaceId: string }
  | { kind: "vault"; vaultId: string };

export type VaultViewKind = "desk" | "studio" | "lineage" | "network" | "knowledge" | "tags";

export type VaultTabTarget =
  | { type: "view"; view: VaultViewKind; filter?: VaultListFilter }
  | { type: "note"; noteId: string; segment?: "wechat" | "xhs" | "gallery" };

// src/types/block.ts — WorkspaceTab 增加一个可选字段，旧数据不受影响
export interface WorkspaceTab {
  // ...existing fields
  vault?: { vaultId: string; target: VaultTabTarget };
}
```

- **`useAppStore` 改动尽量少**：
  - 新增 `activeSurface`，以及 `switchSurface` / `openVaultTab`。
  - Vault 标签的 `spaceId` 填 `vaultId`、`docId` 填 `null`，现有按 `docId` 工作的逻辑会自然跳过这些标签。
  - 激活标签时，按 `tab.vault` 是否存在同步 `activeSurface`。
  - `NavigationSnapshot` 增加可选字段 `vault`，让 `⌘[` / `⌘]` 能覆盖 Vault 内的跳转。
- **`useVaultStore` 独立**：负责快照、健康度、队列、搜索、采集任务和乐观更新。乐观更新失败（`STALE` / `VALIDATION_REJECTED`）时回滚到服务端结果，并用 toast 说明原因。
- **标签页行为**：
  - Vault 标签显示只读角标（`lucide:Lock`）。
  - 笔记被外部重命名或删除时，标签内显示「文件已移动或删除」，并提供按 stem 重新定位的入口。
  - 同一篇笔记只保留一个标签，重复打开时直接聚焦已有标签。

### 5.2 侧栏（`Sidebar.tsx`）

- **界面切换器**：顶部是 `Blog-Notes`（纯色 `KB` 徽章），下方保留原有 SQLite 空间。
- **Vault 激活时的导航**：
  - 工作台：主编台（`LayoutDashboard`）· 观点与产出（`PenLine`，二期）· 探索（`Network`，三期，折叠）· 层级标签（`Tags`）。
  - 六区树：`00_Inbox` 到 `90_System`，带实时篇数；`00_Inbox` 有积压时数字使用强调色。
  - 底部状态行：健康度圆点、`秒级同步` 时间戳。

### 5.3 主编台（`VaultDeskView.tsx`，一期主角）

```text
+-------------------------------------------------------------------------------------+
| [快采] 粘贴公众号 / X 链接，或输入一条闪念…                               [入库] (二期) |
+-------------------------------------------------------------------------------------+
| ● 校验通过 · 0 错误 · 0 警告    9 篇   seed 33% ▕████████░░▏ evergreen 67%   输入/输出 ▁▂▅ |
+-------------------------------------------------------------------------------------+
| 待精读审批 (0)       | 待转化金矿 (1)                   | 待开写选题 (1)                |
|  收件箱清空 ✓        | AI视觉去廉价感四步管线           | 多Agent为什么总打架…          |
|                      | ❝消除AI作品荧光蓝紫廉价感…❞      | 角度：外层确定性门禁 + …      |
|                      | [记观点] [转选题]                | [复制扩写指令] [打开]         |
+----------------------+----------------------------------+-------------------------------+
| 待发布登记 (0)                         | 长期停在 seed (0)                                   |
|  暂无在写的内容包                       |  没有超过 14 天未推进的 seed 笔记 ✓                 |
+-------------------------------------------------------------------------------------+
| 全部笔记   [全部 9] [素材] [常青] [产出]          排序：最近更新 ▾      [卡片 | 列表]    |
| （Summary 优先的高密度卡片流，保留 v1 设计）                                          |
+-------------------------------------------------------------------------------------+
```

**队列判定规则**（Rust 侧 `graph.rs` 计算）

| 队列 | 判定 | 排序 | 一键动作 |
| --- | --- | --- | --- |
| 待精读审批 | `00_Inbox/*.md` | 积压天数从多到少 | 复制 `请用 inbox-triage 精读：<rel paths>`（最多 5 篇，与 Skill 的单批上限一致） |
| 待转化金矿 | `is_untapped_goldmine` | `updated` 从新到旧 | `记观点` / `转选题` → `VaultDeriveModal`（二期）；一期为复制派生指令 |
| 待开写选题 | `40_Content/ideas/*`，且没有任何内容包通过 `related` 或同名主题关联它 | `created` 从新到旧 | 复制扩写 Prompt（关联知识卡、素材卡加两份 `30_Me/profile`）、打开 |
| 待发布登记 | `40_Content/drafts/*` 包 | 包日期从旧到新 | 打开、`登记发布`（二期） |
| 长期停滞 | `status: seed`、`role: Content` 且 `updated` 距今超过 `stale_days` | 停滞天数从多到少 | 打开 |

**其他区块**

- **健康条**：数据来自 `VaultHealthDto`。点击错误数会展开 issue 列表，每条都能跳转到对应笔记。`validator_available = false` 时显示「无法校验（未找到 python3 或脚本）」。
- **输入/输出比**：用迷你柱状图展示最近 6 个月的 `sources_added`、`knowledge_added`、`published`，悬停查看具体数值。
- **空队列**：每个队列都有空状态文案（如「收件箱清空 ✓」），不渲染空白卡片。

### 5.4 单篇阅读页（`VaultNoteReaderView.tsx` + `VaultInspectorPanel.tsx`）

- **渲染**：
  - 新建 `ReadOnlyCraftRenderer.tsx`，使用 `useEditor({ editable: false, extensions: craftReadOnlyExtensions, content })`。扩展复用现有的 Callout、Table、CodeBlock（lowlight）、Mermaid、Image、WikiLink、Divider，并抽出一份无编辑交互（拖拽柄、斜杠菜单、气泡菜单）的扩展集。
  - **`markdown.rs` 需要补的语法**：
    - `![[path|alt]]` / `![[path|300]]` 转为 Image 节点，`src` 写成 `vault://localhost/<resolved>`；
    - `[[目标#章节|别名]]` 转为 wikiLink 节点，属性中带上已解析的 `noteId` 和 `heading`。
  - 正文不经过 SQLite，也不产生任何 Block 记录。
- **双链交互**：点击胶囊在新标签打开目标（`⌘` 加点击在后台打开）；悬停 300ms 后浮出目标的 `summary`；断链胶囊显示为灰色虚线。
- **顶部元数据卡**：
  - 阶段路径、标题；
  - `status` 胶囊（可选值按分区收窄）、`tags`（可增删，带补全）、`summary`（行内编辑）；
  - `angle` 与目标平台只读展示；
  - 所有编辑都携带 `contentHash`。
- **内容包分段器**：打开 `drafts/` 或 `published/` 包内的文件时，顶部显示「公众号长文 / 小红书图文 / 配图画廊」三个分段，切换时不新开标签。
- **右侧 Inspector**：
  - **血缘**：上游素材、下游产出、同层关联、所属 MOC；Context 节点单独放在「上下文」折叠区。
  - **反向链接**：带前后 60 字上下文摘录。
  - **大纲**：H1–H3，点击平滑滚动定位。
  - **动作**：衍生观点、立项选题（二期）、复制 Agent 指令、在外部编辑器打开（来自 `list_external_editors`）。

### 5.5 `⌘K` 快速检索（`QuickSearchModal.tsx`）

- Vault 激活时调用 `search_vault`。结果行显示分区徽章、标题、`summary` 和命中片段，回车新开标签进入阅读页。
- Craft 空间激活时保持原有行为不变。

### 5.6 观点与产出看板（`VaultOutputStudioView.tsx`，二期）

- **四列**：观点（`30_Me/thoughts`）→ 选题池（`40_Content/ideas`）→ 在写（`drafts` 包）→ 已发布（`published` 包）。
- **列内卡片只读，不支持跨列拖拽**；阶段跃迁只通过明确的动作完成（立选题、登记发布）。
- 内容包卡片同时显示公众号字数、小红书状态和配图数。
- 选题卡上可以复制扩写 Prompt。

### 5.7 探索视图（三期，当知识卡达到 30 篇以上时启用）

- **血缘流**：三列（素材 / 知识 / 产出）加 SVG 贝塞尔曲线，默认排除 Context 节点。节点超过 60 个时自动进入**聚焦模式**：只展示所选节点的上下游两跳。
- **主题网络**：按 MOC 或一级标签分组聚焦，节点半径按入度映射，排除 Context 节点。
- **知识矩阵**：概念 / SOP / 案例三栏，或按 MOC 分组；可以单独筛选金矿。

---

## 六、项目规范同步

- **XT_Carft `AGENTS.md`**，在「数据与状态分离」下补充：
  > **Mounted Vault 例外**：挂载的 Blog-Notes 以 Markdown 文件为唯一事实源，由 Rust（`src-tauri/src/vault/`）作为唯一写入方，写入范围限于 Frontmatter 元数据、模板派生笔记、Inbox 快采与发布登记，正文永远只读；前端禁止直接读写文件系统。
- **`docs/craft_clone_spec.md`**：在架构章节中注明 Vault 只读阅读链路（`markdown.rs` → 只读 TipTap）与 `vault://` 协议。
- **Blog-Notes**：只改 `validate_kb.py`（§三），其余文件保持不变。

---

## 七、分期交付与文件清单

| 期 | 范围 | 验收体验 |
| --- | --- | --- |
| **一期：主编台** | `validate_kb.py --json`；`vault/` 下的 index、links、graph、health、writer（仅 Frontmatter）、watcher、protocol、external；主编台、阅读页、Inspector、TabBar 集成、侧栏、`⌘K` | 打开 App 3 秒内知道「今天该处理什么」，能一键把任务交给 Agent，能安全地改元数据 |
| **二期：产出闭环** | runner（快采）、派生观点和选题、`VaultDeriveModal`、观点与产出看板、`mark_package_published`、输入/输出比 | 一条链接从采集一路走到发布登记，全程不离开 XT |
| **三期：探索** | 血缘流、主题网络、知识矩阵 | 知识卡达到 30 篇以上时，图谱真正有信息量 |

**文件清单**

- **Blog-Notes**：`[修改]` `90_System/scripts/validate_kb.py`（`--json`）
- **Rust**：
  - `[新增]` `src-tauri/src/vault/{mod,index,links,graph,health,writer,runner,watcher,protocol,external}.rs`
  - `[新增]` `src-tauri/tests/fixtures/blog-notes/`（当前库在 commit `c74df72` 时的快照，去掉 `.obsidian` 与大图，只保留 1 张图片用于协议测试）
  - `[修改]` `src-tauri/src/lib.rs`：注册 `VaultManagerState`、命令、`vault://` 协议与 watcher 任务
  - `[修改]` `src-tauri/src/markdown.rs`：Obsidian 嵌入与带章节和别名的双链节点
  - `[修改]` `src-tauri/Cargo.toml`：仅在必要时新增 `sha2`
- **前端**：
  - `[新增]` `src/types/vault.ts`、`src/store/useVaultStore.ts`
  - `[新增]` `src/components/vault/{VaultDeskView,VaultNoteReaderView,VaultInspectorPanel,ReadOnlyCraftRenderer,VaultQueueColumn,VaultHealthStrip}.tsx`
  - `[新增]`（二期）`VaultDeriveModal.tsx`、`VaultOutputStudioView.tsx`、`VaultQuickCaptureBar.tsx`、`VaultPublishModal.tsx`
  - `[新增]`（三期）`VaultLineageView.tsx`、`VaultNetworkView.tsx`、`VaultKnowledgeView.tsx`
  - `[修改]` `src/types/block.ts`（`WorkspaceTab.vault?`）、`src/lib/tauri.ts`、`src/store/useAppStore.ts`（`activeSurface` 与 Vault 标签）
  - `[修改]` `src/components/layout/{Sidebar,AppShell,TopBar,TabBar,QuickSearchModal}.tsx`
- **规范**：`[修改]` `AGENTS.md`、`docs/craft_clone_spec.md`

---

## 八、验收门禁

1. **编译与类型检查**：`npm run typecheck`、`npm run build`、`npm run check:rust` 全部零报错。
2. **Rust 单元与集成测试**（`cargo test`，**只依赖 fixture，不读实时库**）：
   - **索引**：fixture 共 9 篇；分区计数正确；《AI视觉去廉价感四步管线》是唯一金矿；`写作风格与平台规范` 和 `知识库总览-MOC` 被识别为 Context 节点。
   - **契约**：对 fixture 运行 `python3 validate_kb.py --check --json --root <fixture>`，其 `links` 与 Rust 解析出的 Content 出链集合逐篇一致（找不到 python3 时跳过并打印警告）。
   - **写回**：
     - 正文字节零变化；
     - 块列表和行内列表的风格得以保留；
     - `"[[...]]"`、注释、key 顺序不变；
     - LF 和 CRLF 两种文件都能正确处理；
     - `expectedHash` 不一致时返回 `STALE`；
     - 人为制造新增 error 时触发回滚，且回滚后文件字节与原文件一致。
   - **采集分类**：用假脚本覆盖 `exit 0`（新建）、`exit 0`（已存在）、`exit 2`、`exit 1` 四种情形。
   - **协议**：`..`、绝对路径、指向库外的符号链接全部被拒绝。
3. **前端回归**：`npm run test:unit` 全部通过；Craft SQLite 空间的标签页、搜索、回收站行为不变。
4. **实机冒烟测试**（手工，在实时库上执行）：
   - 打包后**从 Finder 或 Dock 启动**，确认能找到 `node` 和 `ego-browser`（二期）；
   - 在 Obsidian 打开的同时于 XT 修改某篇笔记的 `status`，Obsidian 能正确重载，且下一次自动提交的 diff 只包含 Frontmatter 的这两行；
   - Obsidian-Git 执行 pull 之后，XT 在 3 秒内自动刷新。
