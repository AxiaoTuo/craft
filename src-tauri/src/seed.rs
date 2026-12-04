use rusqlite::{params, Connection};
use serde_json::{json, Value};

struct SeedBlock<'a> {
    id: &'a str,
    parent_id: Option<&'a str>,
    space_id: &'a str,
    folder_id: Option<&'a str>,
    block_type: &'a str,
    rank: &'a str,
    is_deleted: i64,
    content: Value,
    style: Value,
}

const PRESET_GLASS_SVG: &str = "data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%201200%20640%22%20fill%3D%22none%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22bg1%22%20x1%3D%220%22%20y1%3D%220%22%20x2%3D%221200%22%20y2%3D%22640%22%20gradientUnits%3D%22userSpaceOnUse%22%3E%3Cstop%20offset%3D%220%25%22%20stop-color%3D%22%23E0EEFF%22%2F%3E%3Cstop%20offset%3D%2248%25%22%20stop-color%3D%22%23EDE7FF%22%2F%3E%3Cstop%20offset%3D%22100%25%22%20stop-color%3D%22%23FFE6EE%22%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%22orb1%22%20x1%3D%22180%22%20y1%3D%2280%22%20x2%3D%22720%22%20y2%3D%22540%22%20gradientUnits%3D%22userSpaceOnUse%22%3E%3Cstop%20offset%3D%220%25%22%20stop-color%3D%22%230087FF%22%20stop-opacity%3D%220.72%22%2F%3E%3Cstop%20offset%3D%22100%25%22%20stop-color%3D%22%236366F1%22%20stop-opacity%3D%220.18%22%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%22orb2%22%20x1%3D%22560%22%20y1%3D%22140%22%20x2%3D%221060%22%20y2%3D%22580%22%20gradientUnits%3D%22userSpaceOnUse%22%3E%3Cstop%20offset%3D%220%25%22%20stop-color%3D%22%23F43F5E%22%20stop-opacity%3D%220.52%22%2F%3E%3Cstop%20offset%3D%22100%25%22%20stop-color%3D%22%23F59E0B%22%20stop-opacity%3D%220.18%22%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%22glass%22%20x1%3D%22260%22%20y1%3D%22120%22%20x2%3D%22940%22%20y2%3D%22520%22%20gradientUnits%3D%22userSpaceOnUse%22%3E%3Cstop%20offset%3D%220%25%22%20stop-color%3D%22%23FFFFFF%22%20stop-opacity%3D%220.82%22%2F%3E%3Cstop%20offset%3D%22100%25%22%20stop-color%3D%22%23FFFFFF%22%20stop-opacity%3D%220.38%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Crect%20width%3D%221200%22%20height%3D%22640%22%20rx%3D%2228%22%20fill%3D%22url(%23bg1)%22%2F%3E%3Ccircle%20cx%3D%22380%22%20cy%3D%22270%22%20r%3D%22230%22%20fill%3D%22url(%23orb1)%22%2F%3E%3Ccircle%20cx%3D%22830%22%20cy%3D%22360%22%20r%3D%22240%22%20fill%3D%22url(%23orb2)%22%2F%3E%3Cpath%20d%3D%22M0%20450%20C310%20350%20520%20530%20830%20420%20C1000%20360%201110%20390%201200%20355%20L1200%20640%20L0%20640%20Z%22%20fill%3D%22%23FFFFFF%22%20fill-opacity%3D%220.45%22%2F%3E%3Crect%20x%3D%22230%22%20y%3D%22132%22%20width%3D%22740%22%20height%3D%22376%22%20rx%3D%2226%22%20fill%3D%22url(%23glass)%22%20stroke%3D%22%23FFFFFF%22%20stroke-opacity%3D%220.85%22%20stroke-width%3D%222%22%2F%3E%3Crect%20x%3D%22278%22%20y%3D%22182%22%20width%3D%22176%22%20height%3D%2214%22%20rx%3D%227%22%20fill%3D%22%230087FF%22%20fill-opacity%3D%220.48%22%2F%3E%3Crect%20x%3D%22278%22%20y%3D%22218%22%20width%3D%22420%22%20height%3D%2228%22%20rx%3D%229%22%20fill%3D%22%231F2225%22%20fill-opacity%3D%220.78%22%2F%3E%3Crect%20x%3D%22278%22%20y%3D%22266%22%20width%3D%22560%22%20height%3D%2214%22%20rx%3D%227%22%20fill%3D%22%231F2225%22%20fill-opacity%3D%220.28%22%2F%3E%3Crect%20x%3D%22278%22%20y%3D%22294%22%20width%3D%22490%22%20height%3D%2214%22%20rx%3D%227%22%20fill%3D%22%231F2225%22%20fill-opacity%3D%220.20%22%2F%3E%3Crect%20x%3D%22278%22%20y%3D%22348%22%20width%3D%22196%22%20height%3D%22108%22%20rx%3D%2216%22%20fill%3D%22%23FFFFFF%22%20fill-opacity%3D%220.72%22%20stroke%3D%22%230087FF%22%20stroke-opacity%3D%220.22%22%2F%3E%3Crect%20x%3D%22498%22%20y%3D%22348%22%20width%3D%22196%22%20height%3D%22108%22%20rx%3D%2216%22%20fill%3D%22%23FFFFFF%22%20fill-opacity%3D%220.72%22%20stroke%3D%22%238B5CF6%22%20stroke-opacity%3D%220.22%22%2F%3E%3Crect%20x%3D%22718%22%20y%3D%22348%22%20width%3D%22196%22%20height%3D%22108%22%20rx%3D%2216%22%20fill%3D%22%23FFFFFF%22%20fill-opacity%3D%220.72%22%20stroke%3D%22%23F43F5E%22%20stroke-opacity%3D%220.22%22%2F%3E%3C%2Fsvg%3E";

pub fn seed_initial_workspace_if_empty(conn: &mut Connection) -> rusqlite::Result<()> {
    let existing_count: i64 = conn.query_row("SELECT COUNT(*) FROM blocks", [], |r| r.get(0))?;
    if existing_count > 0 {
        return Ok(());
    }

    let now_ms = chrono::Utc::now().timestamp_millis();
    let tx = conn.transaction()?;

    // 1. Knowledge Spaces
    let spaces = [
        (
            "space-personal",
            "Personal Craft",
            "PC",
            "linear-gradient(135deg, #0087FF 0%, #5856D6 100%)",
            "Local-First Vault",
            "a1",
        ),
        (
            "space-agent",
            "Agent Research Lab",
            "AI",
            "linear-gradient(135deg, #10B981 0%, #0EA5E9 100%)",
            "MCP Connected",
            "a2",
        ),
    ];

    for (id, name, badge, gradient, role, rank) in spaces {
        tx.execute(
            "INSERT OR IGNORE INTO spaces (id, name, badge, accent_gradient, role_label, rank)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, name, badge, gradient, role, rank],
        )?;
    }

    // 2. Folder Hierarchy
    let folders: [(&str, &str, Option<&str>, &str, &str, &str, &str); 6] = [
        (
            "folder-architecture",
            "space-personal",
            None,
            "产品与系统架构",
            "Layers",
            "#0087FF",
            "a1",
        ),
        (
            "folder-design-system",
            "space-personal",
            Some("folder-architecture"),
            "macOS 原生视觉语言",
            "Sparkles",
            "#8B5CF6",
            "a2",
        ),
        (
            "folder-reading",
            "space-personal",
            None,
            "深度阅读与拆书",
            "BookOpen",
            "#F59E0B",
            "a3",
        ),
        (
            "folder-life",
            "space-personal",
            None,
            "每周复盘与随笔",
            "Compass",
            "#10B981",
            "a4",
        ),
        (
            "folder-mcp",
            "space-agent",
            None,
            "Agent 协议与记忆",
            "Cpu",
            "#0EA5E9",
            "a1",
        ),
        (
            "folder-workflows",
            "space-agent",
            None,
            "自动化工作流",
            "Workflow",
            "#10B981",
            "a2",
        ),
    ];

    for (id, space_id, parent_id, name, icon, accent, rank) in folders {
        tx.execute(
            "INSERT OR IGNORE INTO folders (id, space_id, parent_id, name, icon, accent_color, rank)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, space_id, parent_id, name, icon, accent, rank],
        )?;
    }

    // 3. Unified Blocks (Pages, Nested Cards, and Content Blocks)
    let blocks = vec![
        // =========================================================================
        // Root Page 1: Craft Architecture Blueprint
        // =========================================================================
        SeedBlock {
            id: "doc-craft-architecture",
            parent_id: None,
            space_id: "space-personal",
            folder_id: Some("folder-architecture"),
            block_type: "page",
            rank: "a1",
            is_deleted: 0,
            content: json!({
                "title": "Craft 本地复刻版：双通道 Agent-Native 架构蓝图",
                "text": "Craft 本地复刻版：双通道 Agent-Native 架构蓝图",
                "subtitle": "融合 macOS 原生毛玻璃微交互与 SQLite + MCP 双端读写引擎",
                "icon": "🏛️",
                "starred": true
            }),
            style: json!({
                "hierarchy": "title",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default",
                "pageStyle": {
                    "fontFamily": "sans",
                    "backdrop": "default",
                    "pageWidth": "standard",
                    "showCoverBand": true,
                    "showSubtitleMeta": true
                }
            }),
        },
        SeedBlock {
            id: "blk-arch-1",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "callout",
            rank: "a1",
            is_deleted: 0,
            content: json!({
                "text": "核心设计哲学：既保留 Craft 令人愉悦的物理弹簧手感与纸张审美，又彻底打破云端封闭孤岛，让本地 AI Agent 能以一等公民身份共同维护知识库。",
                "calloutIcon": "💡"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "blue"
            }),
        },
        SeedBlock {
            id: "blk-arch-2",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "heading",
            rank: "a2",
            is_deleted: 0,
            content: json!({
                "text": "1. 万物皆块（Everything is a Block）统一存储模型"
            }),
            style: json!({
                "hierarchy": "title",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default"
            }),
        },
        SeedBlock {
            id: "blk-arch-3",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "text",
            rank: "a3",
            is_deleted: 0,
            content: json!({
                "text": "在底层 SQLite 数据库中，页面（Page）、嵌套卡片（Card）与普通段落（Heading / Text / Todo / Code）共享同一张 blocks 表。通过 Fractional Indexing 字符串维护顺序，拖拽重排仅需单行 O(1) 更新。"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default"
            }),
        },
        SeedBlock {
            id: "blk-arch-4",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "text",
            rank: "a4",
            is_deleted: 0,
            content: json!({
                "text": "所有非编辑区域严格启用 select-none 与 overscroll-behavior: none，配合 NSVisualEffectMaterial::Sidebar 毛玻璃，彻底消除传统 WebView 应用的廉价网页感。"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "focus",
                "align": "left",
                "listStyle": "none",
                "color": "violet"
            }),
        },
        SeedBlock {
            id: "blk-arch-9",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "card",
            rank: "a5",
            is_deleted: 0,
            content: json!({
                "title": "Framer Motion Hero 共享元素转场规范",
                "text": "Framer Motion Hero 共享元素转场规范",
                "subtitle": "包含 stiffness: 350, damping: 30 弹簧基准参数与 Card NodeView 嵌套画布设计",
                "secondaryText": "包含 stiffness: 350, damping: 30 弹簧基准参数与 Card NodeView 嵌套画布设计",
                "icon": "🗂️",
                "cardBadge": "Subpage Card",
                "cardTheme": "sunset",
                "starred": true
            }),
            style: json!({
                "hierarchy": "strong",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "amber",
                "pageStyle": {
                    "fontFamily": "sans",
                    "backdrop": "paper",
                    "pageWidth": "standard",
                    "showCoverBand": true,
                    "showSubtitleMeta": true
                }
            }),
        },
        SeedBlock {
            id: "blk-arch-5",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "heading",
            rank: "a6",
            is_deleted: 0,
            content: json!({
                "text": "2. Phase 3 灵魂交互与持久化里程碑"
            }),
            style: json!({
                "hierarchy": "heading",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default"
            }),
        },
        SeedBlock {
            id: "blk-arch-6",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "todo",
            rank: "a7",
            is_deleted: 0,
            content: json!({
                "text": "Rust rusqlite 本地数据库自动初始化 + FTS5 全文检索触发器",
                "checked": true
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "todo",
                "color": "emerald"
            }),
        },
        SeedBlock {
            id: "blk-arch-7",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "todo",
            rank: "a8",
            is_deleted: 0,
            content: json!({
                "text": "任意文本块一键转为卡片（Card），点击卡片触发 layoutId 共享元素放大转场",
                "checked": true
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "todo",
                "color": "blue"
            }),
        },
        SeedBlock {
            id: "blk-arch-quote",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "quote",
            rank: "a9",
            is_deleted: 0,
            content: json!({
                "text": "把思考留在流动的纸面上，把结构交给丝滑的块与卡片——本地优先让每一行笔记都真正属于你自己。"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "focus",
                "align": "left",
                "listStyle": "none",
                "color": "blue"
            }),
        },
        SeedBlock {
            id: "blk-arch-8",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "code",
            rank: "aA",
            is_deleted: 0,
            content: json!({
                "language": "rust",
                "text": "apply_vibrancy(\n    &main_window,\n    NSVisualEffectMaterial::Sidebar,\n    Some(NSVisualEffectState::FollowsWindowActiveState),\n    None,\n)?;"
            }),
            style: json!({
                "hierarchy": "caption",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "gray"
            }),
        },
        SeedBlock {
            id: "blk-arch-div",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "divider",
            rank: "aB",
            is_deleted: 0,
            content: json!({ "text": "---" }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default"
            }),
        },
        SeedBlock {
            id: "blk-arch-img",
            parent_id: Some("doc-craft-architecture"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "image",
            rank: "aC",
            is_deleted: 0,
            content: json!({
                "text": "macOS 原生毛玻璃光影与流体几何构图",
                "imageSrc": PRESET_GLASS_SVG,
                "imageAlt": "Craft 视觉封面插画",
                "imageCaption": "图 1 · macOS 原生毛玻璃光影与块级卡片视觉层次",
                "imageWidth": "standard"
            }),
            style: json!({
                "hierarchy": "caption",
                "decoration": "none",
                "align": "center",
                "listStyle": "none",
                "color": "default"
            }),
        },

        // =========================================================================
        // Nested Child Blocks inside Card `blk-arch-9` (Level-1 Subpage)
        // =========================================================================
        SeedBlock {
            id: "blk-hero-1",
            parent_id: Some("blk-arch-9"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "callout",
            rank: "a1",
            is_deleted: 0,
            content: json!({
                "text": "Hero 转场核心原理：父页面中的 Card NodeView 与子页面主画布绑定相同的 layoutId=\"card-${block.id}\"，点击展开与按 Cmd+[ 返回均沿同一物理弹簧轨迹平滑插值。",
                "calloutIcon": "✨"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "amber"
            }),
        },
        SeedBlock {
            id: "blk-hero-2",
            parent_id: Some("blk-arch-9"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "heading",
            rank: "a2",
            is_deleted: 0,
            content: json!({
                "text": "1. Craft 物理弹簧曲线基准参数"
            }),
            style: json!({
                "hierarchy": "heading",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default"
            }),
        },
        SeedBlock {
            id: "blk-hero-3",
            parent_id: Some("blk-arch-9"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "code",
            rank: "a3",
            is_deleted: 0,
            content: json!({
                "language": "typescript",
                "text": "export const CRAFT_SPRING: Transition = {\n  type: \"spring\",\n  stiffness: 350,\n  damping: 30,\n  mass: 0.8,\n};"
            }),
            style: json!({
                "hierarchy": "caption",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "gray"
            }),
        },
        SeedBlock {
            id: "blk-hero-4",
            parent_id: Some("blk-arch-9"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "todo",
            rank: "a4",
            is_deleted: 0,
            content: json!({
                "text": "支持多层卡片无限嵌套，点击下方二级子卡片可继续深入下一层画布",
                "checked": true
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "todo",
                "color": "emerald"
            }),
        },
        SeedBlock {
            id: "blk-hero-nested-card",
            parent_id: Some("blk-arch-9"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "card",
            rank: "a5",
            is_deleted: 0,
            content: json!({
                "title": "二级嵌套卡片：无限层级面包屑与返回栈实验",
                "text": "二级嵌套卡片：无限层级面包屑与返回栈实验",
                "subtitle": "演示 Page → Card L1 → Card L2 的连续弹簧展开与逐级 Cmd+[ 缩回",
                "secondaryText": "演示 Page → Card L1 → Card L2 的连续弹簧展开与逐级 Cmd+[ 缩回",
                "icon": "🧭",
                "cardBadge": "Nested Card · L2",
                "cardTheme": "ocean"
            }),
            style: json!({
                "hierarchy": "strong",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "blue",
                "pageStyle": {
                    "fontFamily": "sans",
                    "backdrop": "slate",
                    "pageWidth": "standard",
                    "showCoverBand": true,
                    "showSubtitleMeta": true
                }
            }),
        },

        // =========================================================================
        // Nested Child Blocks inside Level-2 Card `blk-hero-nested-card`
        // =========================================================================
        SeedBlock {
            id: "blk-nested-l2-1",
            parent_id: Some("blk-hero-nested-card"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "text",
            rank: "a1",
            is_deleted: 0,
            content: json!({
                "text": "欢迎来到第 2 层嵌套卡片画布！观察顶部面包屑已同步展示完整路径，按下 Cmd+[ 或点击左上角返回箭头即可沿原卡片位置平滑缩回上一层。"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "focus",
                "align": "left",
                "listStyle": "none",
                "color": "blue"
            }),
        },
        SeedBlock {
            id: "blk-nested-l2-2",
            parent_id: Some("blk-hero-nested-card"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "callout",
            rank: "a2",
            is_deleted: 0,
            content: json!({
                "text": "在这层画布中输入的所有文字同样享受 300ms 防抖自动落盘与 Cmd+K FTS5 毫秒级检索直达。",
                "calloutIcon": "🎯"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "emerald"
            }),
        },

        // =========================================================================
        // Root Page 2: Visual & Typography Craft Manual
        // =========================================================================
        SeedBlock {
            id: "doc-visual-craft",
            parent_id: None,
            space_id: "space-personal",
            folder_id: Some("folder-design-system"),
            block_type: "page",
            rank: "a2",
            is_deleted: 0,
            content: json!({
                "title": "macOS 视觉微交互与排版美学手册",
                "text": "macOS 视觉微交互与排版美学手册",
                "subtitle": "为什么衬线体、1px 半透明描边与克制阴影决定了阅读沉浸感",
                "icon": "🎨",
                "starred": true
            }),
            style: json!({
                "hierarchy": "title",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default",
                "pageStyle": {
                    "fontFamily": "serif",
                    "backdrop": "morning",
                    "pageWidth": "standard",
                    "showCoverBand": true,
                    "showSubtitleMeta": true
                }
            }),
        },
        SeedBlock {
            id: "blk-vis-1",
            parent_id: Some("doc-visual-craft"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "text",
            rank: "a1",
            is_deleted: 0,
            content: json!({
                "text": "优秀的知识工具应当像一张温润的棉浆纸——当你开始思考时，界面退隐于无形；当你需要组织结构时，卡片与层级又如精密仪器般顺滑响应。"
            }),
            style: json!({
                "hierarchy": "subtitle",
                "decoration": "focus",
                "align": "left",
                "listStyle": "none",
                "color": "rose"
            }),
        },
        SeedBlock {
            id: "blk-vis-2",
            parent_id: Some("doc-visual-craft"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "heading",
            rank: "a2",
            is_deleted: 0,
            content: json!({ "text": "三套原生字体气质切换" }),
            style: json!({
                "hierarchy": "heading",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default"
            }),
        },
        SeedBlock {
            id: "blk-vis-3",
            parent_id: Some("doc-visual-craft"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "text",
            rank: "a3",
            is_deleted: 0,
            content: json!({
                "text": "可在右侧检查器一键切换 Sans（SF Pro 现代利落）、Serif（New York / 宋体书卷质感）与 Mono（SF Mono 技术手稿），满足架构设计、长文随笔与代码笔记的不同心流。"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default"
            }),
        },
        SeedBlock {
            id: "blk-vis-4",
            parent_id: Some("doc-visual-craft"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "callout",
            rank: "a4",
            is_deleted: 0,
            content: json!({
                "text": "小贴士：点击页面中的任意段落块，可通过左侧抓手菜单、右侧检查器或快捷键 Cmd+Shift+G 将其一键坍缩为精美子页面卡片。",
                "calloutIcon": "💡"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "amber"
            }),
        },

        // =========================================================================
        // Root Page 3: Today's Daily Note
        // =========================================================================
        SeedBlock {
            id: "doc-daily-today",
            parent_id: None,
            space_id: "space-personal",
            folder_id: Some("folder-life"),
            block_type: "page",
            rank: "a3",
            is_deleted: 0,
            content: json!({
                "title": "2026 年 11 月 25 日 · 今日随记",
                "text": "2026 年 11 月 25 日 · 今日随记",
                "subtitle": "星期三 · Daily Note · 推进 Phase 3 本地持久化与卡片转场",
                "icon": "📅",
                "dailyDate": "11月25日",
                "starred": false
            }),
            style: json!({
                "hierarchy": "title",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default",
                "pageStyle": {
                    "fontFamily": "sans",
                    "backdrop": "paper",
                    "pageWidth": "standard",
                    "showCoverBand": false,
                    "showSubtitleMeta": true
                }
            }),
        },
        SeedBlock {
            id: "blk-day-1",
            parent_id: Some("doc-daily-today"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "heading",
            rank: "a1",
            is_deleted: 0,
            content: json!({ "text": "今日推进重点（Top 3 Priorities）" }),
            style: json!({
                "hierarchy": "heading",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default"
            }),
        },
        SeedBlock {
            id: "blk-day-2",
            parent_id: Some("doc-daily-today"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "todo",
            rank: "a2",
            is_deleted: 0,
            content: json!({
                "text": "打通 Tauri v2 + Rust rusqlite 本地数据库与 FTS5 全文检索引擎",
                "checked": true
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "todo",
                "color": "emerald"
            }),
        },
        SeedBlock {
            id: "blk-day-3",
            parent_id: Some("doc-daily-today"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "todo",
            rank: "a3",
            is_deleted: 0,
            content: json!({
                "text": "实现 Craft 灵魂级「块转卡片（Card）」与 Framer Motion Hero 转场",
                "checked": true
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "todo",
                "color": "blue"
            }),
        },
        SeedBlock {
            id: "blk-day-4",
            parent_id: Some("doc-daily-today"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "todo",
            rank: "a4",
            is_deleted: 0,
            content: json!({
                "text": "预留 Phase 4 Local MCP Server 知识读写工具接口",
                "checked": false
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "todo",
                "color": "default"
            }),
        },
        SeedBlock {
            id: "blk-day-5",
            parent_id: Some("doc-daily-today"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "text",
            rank: "a5",
            is_deleted: 0,
            content: json!({
                "text": "晚间灵感：Daily Notes 未来可以支持外部 AI Agent 在每晚 22:00 自动汇总当天所有修改过的文档卡片，生成结构化复盘摘要。"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "focus",
                "align": "left",
                "listStyle": "none",
                "color": "amber"
            }),
        },

        // =========================================================================
        // Root Page 4: Tools for Thought Reading Notes (+ Nested Book Excerpt Card)
        // =========================================================================
        SeedBlock {
            id: "doc-reading-notes",
            parent_id: None,
            space_id: "space-personal",
            folder_id: Some("folder-reading"),
            block_type: "page",
            rank: "a4",
            is_deleted: 0,
            content: json!({
                "title": "《Tools for Thought》读书卡片：媒介如何重塑人类思考",
                "text": "《Tools for Thought》读书卡片：媒介如何重塑人类思考",
                "subtitle": "从 Vannevar Bush 的 Memex 到现代块级双向链接与 AI 协作者",
                "icon": "📖",
                "starred": true
            }),
            style: json!({
                "hierarchy": "title",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default",
                "pageStyle": {
                    "fontFamily": "serif",
                    "backdrop": "sage",
                    "pageWidth": "wide",
                    "showCoverBand": true,
                    "showSubtitleMeta": true
                }
            }),
        },
        SeedBlock {
            id: "blk-read-1",
            parent_id: Some("doc-reading-notes"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "text",
            rank: "a1",
            is_deleted: 0,
            content: json!({
                "text": "真正的思考工具不只是信息的档案柜，而是一个能够不断重组概念颗粒度的实验台。"
            }),
            style: json!({
                "hierarchy": "title",
                "decoration": "focus",
                "align": "left",
                "listStyle": "none",
                "color": "emerald"
            }),
        },
        SeedBlock {
            id: "blk-read-2",
            parent_id: Some("doc-reading-notes"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "text",
            rank: "a2",
            is_deleted: 0,
            content: json!({
                "text": "Craft 最迷人的创造在于「块转卡片（Block to Card）」：一段随手写下的灵感无需新建笨重的文件夹，原地即可坍缩为一张精致的视觉卡片，点开又是无限延伸的子画布。"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default"
            }),
        },
        SeedBlock {
            id: "blk-read-card-1",
            parent_id: Some("doc-reading-notes"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "card",
            rank: "a3",
            is_deleted: 0,
            content: json!({
                "title": "经典原文精读：Memex 联想轨迹（Associative Trails）",
                "text": "经典原文精读：Memex 联想轨迹（Associative Trails）",
                "subtitle": "1945 年《The Atlantic》前瞻构想：按人类联想方式而非死板目录树索引知识",
                "secondaryText": "1945 年《The Atlantic》前瞻构想：按人类联想方式而非死板目录树索引知识",
                "icon": "🌿",
                "cardBadge": "Reading Card",
                "cardTheme": "forest"
            }),
            style: json!({
                "hierarchy": "strong",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "emerald",
                "pageStyle": {
                    "fontFamily": "serif",
                    "backdrop": "sage",
                    "pageWidth": "standard",
                    "showCoverBand": true,
                    "showSubtitleMeta": true
                }
            }),
        },
        SeedBlock {
            id: "blk-memex-1",
            parent_id: Some("blk-read-card-1"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "quote",
            rank: "a1",
            is_deleted: 0,
            content: json!({
                "text": "人类大脑通过联想（Association）工作：抓住一条线索的瞬间，下一个由思维脉络牵引的节点便即刻跃入脑海。"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "focus",
                "align": "left",
                "listStyle": "none",
                "color": "emerald"
            }),
        },
        SeedBlock {
            id: "blk-memex-2",
            parent_id: Some("blk-read-card-1"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "text",
            rank: "a2",
            is_deleted: 0,
            content: json!({
                "text": "本地 SQLite FTS5 全文索引与块级卡片嵌套的结合，正是对 Memex 联想轨迹最轻盈的现代回应。"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default"
            }),
        },

        // =========================================================================
        // Root Page 5: Trashed Draft
        // =========================================================================
        SeedBlock {
            id: "doc-legacy-draft",
            parent_id: None,
            space_id: "space-personal",
            folder_id: None,
            block_type: "page",
            rank: "a5",
            is_deleted: 1,
            content: json!({
                "title": "早期同步方案草稿（已归档）",
                "text": "早期同步方案草稿（已归档）",
                "subtitle": "第一阶段暂不引入复杂 CRDT 多人协作，聚焦单机极致体验",
                "icon": "🗂️",
                "starred": false
            }),
            style: json!({
                "hierarchy": "title",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default",
                "pageStyle": {
                    "fontFamily": "mono",
                    "backdrop": "default",
                    "pageWidth": "standard",
                    "showCoverBand": false,
                    "showSubtitleMeta": true
                }
            }),
        },
        SeedBlock {
            id: "blk-trash-1",
            parent_id: Some("doc-legacy-draft"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "text",
            rank: "a1",
            is_deleted: 1,
            content: json!({
                "text": "此草稿已移入废纸篓（Trash），可在左侧导航栏切换 Trash 查看或一键恢复。"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "gray"
            }),
        },

        // =========================================================================
        // Root Page 5b: Unsorted Inbox (Active root page with folder_id = NULL)
        // =========================================================================
        SeedBlock {
            id: "doc-unsorted-inbox",
            parent_id: None,
            space_id: "space-personal",
            folder_id: None,
            block_type: "page",
            rank: "a6",
            is_deleted: 0,
            content: json!({
                "title": "灵感收件箱 · Unsorted Inbox",
                "text": "灵感收件箱 · Unsorted Inbox",
                "subtitle": "未归档至文件夹的根目录文档示例，支持快速整理或直接写作",
                "icon": "📥",
                "starred": false
            }),
            style: json!({
                "hierarchy": "title",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default",
                "pageStyle": {
                    "fontFamily": "sans",
                    "backdrop": "paper",
                    "pageWidth": "standard",
                    "showCoverBand": false,
                    "showSubtitleMeta": true
                }
            }),
        },
        SeedBlock {
            id: "blk-unsorted-1",
            parent_id: Some("doc-unsorted-inbox"),
            space_id: "space-personal",
            folder_id: None,
            block_type: "todo",
            rank: "a1",
            is_deleted: 0,
            content: json!({
                "text": "整理本周零散想法与 #inbox/triage 待办事项",
                "checked": false
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "todo",
                "todoState": "open",
                "color": "default"
            }),
        },

        // =========================================================================
        // Root Page 6: Agent Space - Local MCP Server Spec
        // =========================================================================
        SeedBlock {
            id: "doc-mcp-spec",
            parent_id: None,
            space_id: "space-agent",
            folder_id: Some("folder-mcp"),
            block_type: "page",
            rank: "a1",
            is_deleted: 0,
            content: json!({
                "title": "Local MCP Server 接口契约设计",
                "text": "Local MCP Server 接口契约设计",
                "subtitle": "面向 Claude / Cursor / 本地 Agent 暴露的知识读写工具集",
                "icon": "🤖",
                "starred": true
            }),
            style: json!({
                "hierarchy": "title",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default",
                "pageStyle": {
                    "fontFamily": "mono",
                    "backdrop": "slate",
                    "pageWidth": "wide",
                    "showCoverBand": true,
                    "showSubtitleMeta": true
                }
            }),
        },
        SeedBlock {
            id: "blk-mcp-1",
            parent_id: Some("doc-mcp-spec"),
            space_id: "space-agent",
            folder_id: None,
            block_type: "heading",
            rank: "a1",
            is_deleted: 0,
            content: json!({ "text": "核心 MCP Tools 列表" }),
            style: json!({
                "hierarchy": "heading",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "blue"
            }),
        },
        SeedBlock {
            id: "blk-mcp-2",
            parent_id: Some("doc-mcp-spec"),
            space_id: "space-agent",
            folder_id: None,
            block_type: "code",
            rank: "a2",
            is_deleted: 0,
            content: json!({
                "language": "json",
                "text": "{\n  \"tools\": [\n    \"search_knowledge\",\n    \"get_page_blocks\",\n    \"create_page\",\n    \"append_markdown_as_blocks\"\n  ]\n}"
            }),
            style: json!({
                "hierarchy": "caption",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "blue"
            }),
        },
        SeedBlock {
            id: "blk-mcp-3",
            parent_id: Some("doc-mcp-spec"),
            space_id: "space-agent",
            folder_id: None,
            block_type: "text",
            rank: "a3",
            is_deleted: 0,
            content: json!({
                "text": "当外部 Agent 调用 append_markdown_as_blocks 写入 SQLite 后，Rust 后端立即发射 Tauri Event 通知前端增量刷新对应页面，无需手动重载。"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "focus",
                "align": "left",
                "listStyle": "none",
                "color": "emerald"
            }),
        },

        // =========================================================================
        // Root Page 7: Agent Space - Daily AI Digest Workflow
        // =========================================================================
        SeedBlock {
            id: "doc-agent-digest",
            parent_id: None,
            space_id: "space-agent",
            folder_id: Some("folder-workflows"),
            block_type: "page",
            rank: "a2",
            is_deleted: 0,
            content: json!({
                "title": "每日 AI 资讯自动入库流水线",
                "text": "每日 AI 资讯自动入库流水线",
                "subtitle": "早晨 08:30 自动抓取论文与行业动态并生成 Craft 视觉卡片",
                "icon": "⚡",
                "starred": false
            }),
            style: json!({
                "hierarchy": "title",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default",
                "pageStyle": {
                    "fontFamily": "sans",
                    "backdrop": "rose",
                    "pageWidth": "standard",
                    "showCoverBand": true,
                    "showSubtitleMeta": true
                }
            }),
        },
        SeedBlock {
            id: "blk-wf-1",
            parent_id: Some("doc-agent-digest"),
            space_id: "space-agent",
            folder_id: None,
            block_type: "callout",
            rank: "a1",
            is_deleted: 0,
            content: json!({
                "text": "自动化入库流水线：定时触发 -> 语义去重 -> 结构化提炼 -> 写入 Daily Note 关联卡片。",
                "calloutIcon": "⚡"
            }),
            style: json!({
                "hierarchy": "body",
                "decoration": "block",
                "align": "left",
                "listStyle": "none",
                "color": "rose"
            }),
        },
    ];

    for (idx, blk) in blocks.into_iter().enumerate() {
        let ts = now_ms - ((50usize.saturating_sub(idx)) as i64 * 1000);
        let content_str = serde_json::to_string(&blk.content).unwrap_or_else(|_| "{}".to_string());
        let style_str = serde_json::to_string(&blk.style).unwrap_or_else(|_| "{}".to_string());
        tx.execute(
            "INSERT INTO blocks (
                id, parent_id, space_id, folder_id, type,
                content_json, style_json, rank, created_at, updated_at, is_deleted
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                blk.id,
                blk.parent_id,
                blk.space_id,
                blk.folder_id,
                blk.block_type,
                content_str,
                style_str,
                blk.rank,
                ts,
                ts,
                blk.is_deleted
            ],
        )?;
    }

    tx.commit()?;
    Ok(())
}
