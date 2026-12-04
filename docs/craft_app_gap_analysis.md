# Craft.app (macOS v3.7.1) 功能实现分析与 XT_Carft 差距对比文档

> **分析对象**: `/Applications/Craft.app` (`com.lukilabs.lukiapp`, macOS `v3.7.1`, Build `2801`)  
> **对标工程**: `/Users/axiaotuo/Desktop/XT_Carft` (`Tauri v2 + React 19 + TypeScript + TipTap v3 + SQLite + Axum MCP`)  
> **基准规划**: `docs/craft_clone_spec.md`（符号链接至 `docs/craft.md`）  
> **文档范围**: 覆盖需求 **R1**（本地 Craft.app 功能与交互深度分析）、**R2**（逐项差距对比与代码证据）及 **R3**（单机本地功能边界划定与整改路线图）

---

## Part 1: Craft.app (macOS v3.7.1, Build 2801) 功能实现与交互分析 (R1)

### 1.1 调研方法与数据安全说明

1. **受检应用版本与架构标识**：
   - 本地安装版本为 **`Craft.app` v3.7.1（Build `2801`）**，Bundle ID 为 `com.lukilabs.lukiapp`，最低系统要求 `LSMinimumSystemVersion = 12.0`。
   - 应用采用 **Mac Catalyst (`arm64e-apple-ios-macabi`) + `AppKitGlue.bundle`** 混合架构：核心编辑器与业务视图由 UIKit/SwiftUI/Swift 构建，窗口管理、原生菜单、Dock 菜单、全局 Quick Entry 悬浮面板、标签页与 macOS 拼写检查（`NSSpellChecker`）通过 `AppKitGlue` 桥接原生 AppKit 能力。
2. **macOS TCC 辅助功能权限限制诚实说明**：
   - 调研期间曾尝试通过 `osascript` 调用 `System Events` 只读读取 `Craft.app` 实时菜单栏与 Accessibility UI 树，系统返回错误：`(-1719) 不允许辅助访问`（当前非交互式进程 `AXIsProcessTrusted: false`）。
   - 因此，本分析严格采用**只读静态与资源检查**方式完成，未对 `Craft.app` 注入点击或模拟按键，具体数据来源包括：
     - **Bundle 公开配置与资源**：`Contents/Info.plist`、`Contents/Resources/Localization/translations-en.json`（**5,534** 条本地化键值）与 `translations-zh-Hans.json`、`Contents/Resources/ThemePresets/presets.json`（**101** 套主题预设）、`Contents/Resources/DocumentTemplates/`（**84** 个 `.json` 模板文件，分布于 **10** 个分类目录）、`Contents/Resources/CraftCodeEditor_CraftCodeEditor.bundle/`（`languages.json` **38** 种语言、`themes.json` **19** 种语法主题）、`Contents/Resources/PageStyles/default.css`、`Contents/Resources/TagRules/rules.json`、`Contents/Resources/Metadata.appintents/extract.actionsdata`（**36** 个 Apple Shortcuts App Intents）。
     - **arm64 可执行文件符号与字符串**：提取并交叉核对了菜单标识符（`com.luki.menu.*`）、快捷键清单（`LukiKeyboardShortcutsList.swift`）、斜杠菜单分组（`v2CommandMenu` 的 `g-*` 分组）以及右侧检查器面板类（`v2BlockDetailsSideControlsMac_*`）。
     - **官方文档校验**：对照 Craft 官方帮助中心（`craft-support.mintlify.app`）核实默认快捷键、Markdown 语法规则与功能行为边界。
3. **数据与代码安全保证**：
   - 调研与文档撰写全程对用户本地 Craft 个人笔记、Daily Notes 与空间数据保持 **`0` 次修改**。
   - M1 阶段仅创建本分析文档 `docs/craft_app_gap_analysis.md`，对 `/Users/axiaotuo/Desktop/XT_Carft` 其余源码、配置及 `docs/craft_clone_spec.md` 保持 **`0` 改动**。

---

### 1.2 详细拆解 (a)–(f)

#### (a) 应用菜单与快捷键

Craft.app 通过 Catalyst `buildMenuWithBuilder:` 与 `AppKitGlue` 构建了完整的 9 组 macOS 原生菜单栏（`com.luki.menu.*`）：

| 菜单栏 | 核心菜单项与功能 | 原生快捷键 | 关键依据 |
|---|---|---|---|
| **Craft** | About Craft、Check for Updates… (`commands.check.for.updates`)、Preferences / Settings… (`com.luki.application.openPreferences`)、Switch Account、Lock Craft with Touch ID / Passcode (`preferences.privacy.lock.craft`)、Hide / Quit | `Cmd+,` (Settings) | `Info.plist`, `LukiKeyboardShortcutsList.swift`, `translations-en.json` |
| **File** | New Document (`createNewDocument`)、New Document from Template、New Folder、New Quick Note、Open Quick Entry (`com.luki.file.quickEntry`)、New Tab (`tab.new`)、New Window (`com.luki.file.new.window`)、Open Selection in New Window、Close Tab or Window、Reopen Last Closed Tab、Duplicate/Move Document to…、Export As…（9 种目标）、Import Docs and Notes、Copy Deeplink / Markdown Deeplink、Show in Finder | `Cmd+N` (新建文档), `Opt+Cmd+N` (Quick Note / 今日 Daily Note), `Shift+Cmd+N` (Quick Entry), `Cmd+T` (新标签), `Cmd+W` (关闭标签/窗口), `Shift+Cmd+T` (恢复关闭标签), `Opt+Cmd+L` / `Opt+Shift+Cmd+L` (复制 Deeplink) | `com.luki.menu.file`, `AppKitGlue` |
| **Edit** | Undo / Redo、Cut / Copy / Paste、Paste without Formatting、Copy As…（Markdown / HTML / RTF / Plain Text）、Select All / Select Above / Select Below / Select All Above / Select All Below / Deselect All (`com.luki.menu.multiselect`)、Move（Up / Down / Top / Bottom / Move to Folder/Space/New Doc/Daily Note）、Organize（Group / Ungroup / Convert to Document）、Comments & Reminders（Add/View Comment, Remind Me…）、Find（Find in Page / Find and Replace / Open Search / Use Selection to Search）、Substitutions（Smart Quotes / Smart Dashes）、Spelling | `Cmd+Z` / `Shift+Cmd+Z`, `Shift+Cmd+V` (无格式粘贴), `Ctrl+Cmd+N` (移至新文档), `Cmd+G` / `Shift+Cmd+G` (Group/Ungroup), `Shift+Cmd+M` (评论), `Cmd+F` (页内查找), `Cmd+Delete` (删除块) | `com.luki.menu.edit`, `com.luki.menu.organize`, `com.luki.menu.search` |
| **Insert** | Insert New Block Above / Below、Lists（Todo / Toggle / Bullet / Numbered）、Page / Card、Snippet（Code Block / TeX Formula / Plaintext）、Mermaid Diagram、Table、Collection（Table / Gallery / Kanban）、Separators（Extralight / Light / Regular / Strong）、Page Break、Files & Media（File / Photo Library / Camera / Scan / Sketch / Unsplash / Whiteboard）、Smart Link、Date & Time（Today / Tomorrow / Yesterday / Now）、Block Link / Mention（`@` / `[[`）、Hashtag（`#`）、From Template | `Shift+Enter` / `Shift+Space` (新建块), `Shift+Cmd+K` (块链接/提及), `Shift+Cmd+S` (上下文触发排期/分割线), `Cmd+I` (打开插入面板/Assistant) | `commands.insert.*`, `LukiKeyboardShortcutsList.swift` |
| **Format / Style** | Inline Style（Bold / Italic / Strikethrough / Code / Highlight / Link / Block Link / Inline Equation / Clear Format）、Text Style（Title / Subtitle / Heading / Strong / Body / Caption / Page / Card）、Increase/Decrease Text Size、Indentation（Increase/Decrease）、List Style（Todo / Toggle / Bullet / Numbered / None / Toggle Completion / Open or Close Toggle）、Decorations（Block / Focus）、Alignment（Left / Center / Right / Justify）、Font（`system` / `serif` / `mono` / `rounded`）、Copy Style / Paste Style | `Cmd+B/I/U`, `Shift+Cmd+C` (行内代码), `Shift+Cmd+E` (行内公式), `Shift+Cmd+B` (Block 装饰/高亮), `Ctrl+1..6` (Title→Caption), `Opt+Cmd+6..0` (块/列表/布局预设), `Tab`/`Shift+Tab` (缩进), `Opt+Cmd+C/V` (复制/粘贴样式), `Opt+Cmd+T` (完成待办), `Opt+Shift+Cmd+T` (标记取消) | `com.luki.menu.style`, `craft-support.mintlify.app` |
| **View** | Toggle Left Sidebar、Show/Hide Inspector、Toggle Focus Mode、Show/Hide Tab Bar、Toggle Tab Bar Position、Top of Window（Always Visible / Auto Hide）、Show Presentation Mode、Zoom In / Out / Actual Size、Show/Hide Comments、Open/Close All Toggles | `Cmd+\` (侧边栏), `Cmd+.` (专注模式), `Cmd++` / `Cmd+-` / `Cmd+0` (缩放) | `com.luki.menu.view.*` |
| **Navigate / Go** | Quick Open、Navigate Back / Forward / Into / Out、Go to（Home / All Docs / Starred / Shared with Me / Tasks / Calendar / Templates / Tags / Trash）、Open Link | `Cmd+O` (Quick Open), `Cmd+[`/`]` & `Cmd+←`/`→` (历史/层级), `Opt+Cmd+←`/`→` (进出块), `Opt+Cmd+Return` (打开链接), `Opt+Cmd+1..5` (直达视图) | `com.luki.menu.navigation` |
| **Window** | New Window、Float Window on Top、Switch to Tab 1–9、Next/Previous Tab、Move Tab to Another Window、Full Screen | `Cmd+1..9` (切换标签), `Ctrl+Tab` / `Shift+Cmd+]` (下一标签), `Ctrl+Shift+Tab` / `Shift+Cmd+[` (上一标签) | `com.luki.window.openTabs` |
| **Help** | See All Keyboard Shortcuts、Show Markdown Shortcuts、Help & FAQ、Visit Website / Community、Send Feedback、View Network Logs / Report Sync Error | `Opt+Cmd+,` (查看全部快捷键) | `commands.open.shortcuts`, `commands.show.markdown.shortcuts` |

- **全局 Quick Entry 与任务高频热键**：
  - 全局热键 `Shift+Cmd+Space`（可在 Settings 中自定义）通过 `AppKitGlue.AppKitKeyboardManager` 在后台唤起悬浮 Quick Entry 窗口；面板内 `Shift+Cmd+Enter` 写入今日 Daily Note，`Opt+Cmd+Enter` 创建并继续，`Esc` 关闭。
  - 任务排期热键：`Shift+Cmd+S`（Schedule Task）、`Opt+Shift+Cmd+S`（Schedule for Today）、`Shift+Cmd+D`（Set Deadline）。
- **快捷键发现机制**：内置分组式快捷键弹窗（`General`、`Home Screen`、`Documents`、`Editing`、`Style`、`Organize`、`Window(s)`、`Global Shortcuts`、`Tasks Views`），以及可开关的界面内快捷键提示角标（`preferences.show.keyboard.shortcut.hints`）。
- **Markdown 快捷输入规则**：`# `–`#### `（Title→Strong）、`- ` / `* `（无序）、`1. ` / `1) `（有序）、`[] ` / `[x] ` / `[-] `（待办三态）、`+ `（Toggle 折叠块）、`> ` / `| `（Focus 引用）、```` ``` ```` / `'''`（代码块）、`..-` / `.--` / `---` / `=--`（4 档分割线）、`===`（Page Break）、`$$...$$`（公式）、`**`/`*`/`~~`/`` ` ``/`==`/`::`（行内格式与高亮）。

#### (b) 工作区与导航

1. **多空间体系（Spaces & External Locations）**：
   - 支持 Personal / Private Spaces、Pinned Spaces、Shared Spaces、Team Spaces，以及 **External Locations**（本地硬盘或 iCloud Drive 的空文件夹作为纯本地空间 `space.select.empty.folder`；在外部空间中会自动禁用评论、云端备份、活动历史与 Secret Link 等云功能）。
   - 支持 Space 名称、自定义头像/图标（`SpaceIcons/` + `CraftSpaceAvatarGenerator`）、访问权限（Open/Private）、成员管理及单空间 AI / Tag 开关。
2. **可自定义左侧边栏（`SideNavigator_*`，14 个内置分区）**：
   - 支持拖拽重排与显隐开关（`browse.customize.left.sidebar`），完整分区包括：`Home`、`Imagine / AI`、`All Docs`（支持 Grid / List / Waterfall 布局，6 种排序与隐藏 Daily Notes 开关）、`Unsorted`（`browse.folder.root`，存放未归入任何文件夹的根目录文档）、`Starred`、`Shared with Me`、`Shared Content`、`Calendar / Daily Notes`（内置迷你日期导航 `CraftLeftSideBar_CalendarNavigationControl`）、`Tasks`（显示今日待办角标计数 `navigatorLeftSidebarShowsTodayTasksCount`）、`All Tags`、`Folders`（嵌套树、自定义 Emoji/图标/颜色、文件夹描述、拖拽重排）、`Templates`、`Recently Deleted (Trash)`（30 天保留提示）、`External Locations`。
3. **多标签页、多窗口与顶栏工具条**：
   - `LukiWindowTabBar` 支持标签页切换、关闭、恢复最近关闭标签（`Shift+Cmd+T`）、拖拽标签脱离为独立窗口（`com.luki.tabToWindow`）、窗口置顶（`Float on Top`）、Tab Bar 显隐与顶栏自动隐藏、启动时恢复标签和窗口。
   - 顶栏 `LukiWindowCustomToolBar` 包含：侧边栏开关、前进/后退历史、可点击的面包屑路径（`Space / Folder / Document / Subpage / Card`）、内联搜索框、分享/发布状态按钮、右侧检查器开关、新建文档按钮、实时协作头像区及 AI Assistant 入口。
4. **Quick Open (`Cmd+O`) 与深度检索 (`Cmd+F`)**：
   - **Quick Open (`Cmd+O`)**：基于 `v2CommandMenu` 模糊匹配文档、文件夹、Daily Notes、侧边栏视图、最近搜索与最近打开文档，无精确结果时直接提供 `"Create [query]"` 一键创建。
   - **页内查找与空间检索 (`Cmd+F`)**：页内查找支持穿透嵌套子卡片并显示 `[0] matches` 计数与查找替换；空间级检索支持 `title:"..."` / `content:"..."` 结构化语法与自然语言 Smart Search。

#### (c) 编辑器与块类型

1. **内部块数据模型（`BlockDataModel`）**：
   - 文档为嵌套 `BlockDataModel` 树，核心字段含 `id`、`parentId`/`subBlocks`、`type`（`text`、`code`、`image`、`video`、`line`、`table`、`url`、`object`、`objectList` 等）、`content`、`styleAttributes`（JSON：`textStyle`、`listStyle`、`alignmentStyle`、`layoutStyle`、`fontStyle`、`color`、`indentationLevel`、`userDefinedListNumber`、`decorations`、`lineStyle`、`_runAttributes` 等）、`pageStyleProps`、`pluginData` 与 `properties`。
2. **6 级文本排版与字体尺度（源自 `PageStyles/default.css`）**：
   - `Title`（`24px`, weight `700`）、`Subtitle`（`22px`, `700`）、`Heading`（`20px`, `600`）、`Strong`（`18px`, `600`）、`Body`（Mac `15px` / iOS `17px`, `400`, `line-height: 1.25`）、`Caption`（Mac `13px` / iOS `14px`, `300`）。
   - 4 种字体族：`system`、`system-serif`、`system-mono`、`system-rounded`。
3. **装饰与列表体系**：
   - 2 种装饰：`Focus`（`decorations: {"focus": 1}` 左侧强调竖线）与 `Block`（`decorations: {"block": 1}` 带底色的圆角容器卡片）。
   - 4 种列表：`Bullet`、`Numbered`（支持 `userDefinedListNumber` 自定义起始序号）、`Todo`（三态：未完成 `- [ ]`、已完成 `- [x]`、已取消 `- [-]`，携带排期、截止日、重复规则与提醒）、`Toggle`（`+ ` 创建可折叠子块树，支持单个与全部展开/折叠）。
4. **嵌套页面与卡片（Pages & Cards）**：
   - 支持无限层级 `pageRegular` 与 `pageCard`，包含 **5 种 Card 布局**（`card.wide`、`card.large`、`card.small.right`、`card.small.small.right`、`card.subtle`）以及 **6 种 Card 视觉风格**（`Default`、`Booklet`、`Collage`、`Emoji Cloud`、`Sticky`、`Task`），可配置封面图、渐变、图标或 Emoji。
5. **分割线与分页符**：
   - **4 档线宽**：`Extralight`（`..-`）、`Light`（`.--`）、`Regular`（`---`）、`Strong`（`=--`），配合 **3 种主题线条风格**（`Line`、`Doodle`、`Washi Tape`）。
   - **分页符（Page Break）**：`===` 或 `/pagebreak`，用于 PDF / 打印分页控制。
6. **代码块、TeX 公式与 Mermaid 图表**：
   - **Code Block**：基于 Runestone + TreeSitter，内置 **38 种语言**（`ada` 至 `yaml` + `plaintext`/`other`）与 **19 种语法主题**（`auto`、`atomone`、`aura`、`bbedit`、`darcula`、`dracula`、`githubdark`、`githublight`、`gruvboxdark`、`gruvboxlight`、`materialdark`、`materiallight`、`noctislilac`、`nord`、`sublime`、`tokyonight`、`tokyonightday`、`tokyonightstorm`、`vscodedark`），支持一键复制及 HTML/Mermaid 分栏预览。
   - **TeX Formula**：基于 `iosMath` 渲染块级公式（`/formula`）与行内公式（`$$...$$`, `Shift+Cmd+E`），语法错误时给出明确提示。
   - **Mermaid & Plaintext**：支持实时 Mermaid 图表渲染与分栏预览（`CraftMermaidLiveView`）以及纯文本 Snippet 块。
7. **原生表格（Tables）与集合数据库（Collections）**：
   - **Native Table**：支持表头行/表头列开关、隔行变色、单元格填充色/文字色、边框控制、文本对齐、单元格格式（Text / Number / Percent / Currency / Decimals）、列宽拖拽与重置、升/降序排序、多单元格选区，以及 **27 个本地化公式键 / 22 项公式与方向函数**（`ABOVE`、`BELOW`、`LEFT`、`RIGHT`、`SUM`、`AVERAGE`、`COUNT`、`COUNTA`、`MIN`、`MAX`、`MEDIAN`、`MODE`、`PRODUCT`、`ABS`、`INT`、`ROUND`、`SIGN` 及常量 `PI`/`E`/`LN2`/`LN10`/`LOG2E`/`LOG10E`/`SQRT1_2`/`SQRT2`/`TRUE`/`FALSE`）。
   - **Collections (`object` / `objectList`)**：支持 Table（`CO_IDTV`）、Gallery、Kanban（`CO_Kanban_ColumnView`）多视图，具备 Filter、Multi-Sort、Group By、底部汇总计算（Count/Percent/Average 等）与 **13 种属性类型**（Text、Number、Date、Checkbox、URL、Link to Block、User/Person、Single Select、Multi Select、Relation、Email、Phone、Attachment）。
8. **媒体、文件、涂鸦、白板与智能链接**：
   - 图片（Fill/Fit、Auto/Large/FullWidth、裁切、Unsplash、AI 生图）、视频（`AVPlayer` 内联播放）、文件附件（按扩展名匹配图标 + QuickLook 预览）、原生 Sketch 涂鸦、在线 Whiteboard（`CraftWhiteboard.app`，离线禁用）、Smart Link（在 Text link / Rich Preview / Card / Embed 间切换）。
9. **行内格式、引用徽章、标签与斜杠菜单**：
   - 行内格式支持 Bold / Italic / Bold+Italic / Strikethrough / Code / **9 种自适应高亮色**（Yellow、Lime、Green、Cyan、Blue、Purple、Pink、Red、Gray）+ **自定义 HSB/RGB Hue 拾色器** / Inline Equation / External Link / Block Link / Inline Comment。
   - 输入 `@` 或 `[[` 触发 `blocklink.popover`（搜索文档/子页面/块/空间成员/日期 `Today`/`Tomorrow`/`Yesterday`/Date Picker）并生成可点击引用或 Date Badge；输入 `#tag` 或 `#parent/child` 渲染胶囊标签（受 `TagRules/rules.json` 过滤纯数字 `number-v1` 与 16 进制颜色 `hexcolor-v1`，拒绝空格、Emoji 与超过一层的 `/`）；输入 `:` 触发 Emoji 选择器。
   - `/` 斜杠菜单（`v2CommandMenu`）按 **14 个 `g-*` 逻辑分组**（`g-textstyle`、`g-list`、`g-textformat`、`g-font`、`g-color`、`g-decorations`、`g-align`、`g-indent`、`g-layout`、`g-media`/`g-snippet`、`g-table`/`g-collections`/`g-objectlist`、`g-line`、`g-date`/`g-taskschedule`/`g-taskdeadline`/`g-reminders`、`g-command`/`g-copyAs`/`g-social`）组织全部命令，支持 `Up/Down` 选行、`Right/Left` 进出二级子菜单、`Enter` 执行与 `Esc` 关闭。

#### (d) 右侧样式检查器 (7 Panels)

Craft 右侧栏（`v2BlockDetailsSideControlsMac_*`）拆分为 7 个上下文面板：
1. **Insert Panel (`InsertPanel`)**：提供可点击或直接拖拽至画布的完整块/媒体/模板目录，支持切换插入位置（`At cursor` / `Before Selection` / `After Selection`）。
2. **Style Panel (`StylePanel`)**：随当前选中块动态变化，含 Copy/Paste Format（`Opt+Cmd+C/V`）、Clear Styling、Set as Default Style、Text/List/Font/Alignment/Decorations/Color（含 HSB/RGB 拾色器）、Line Style（Line/Doodle/Washi + 线宽）、Image Fill/Size、Auto Style（AI），以及 Card Style Popover（5 种布局 + 6 种风格 + 封面/图标）。
3. **Theme / Page Style Panel (`ThemePanel`)**：内置 **101 套主题预设**（`ThemePresets/presets.json`）+ `Your Styles` 自定义保存；支持 Backdrop（None / Solid / Gradient 三向渐变 / Image 含模糊与 Faded/Immersive）、Paper 背景与文字色、4 种字体（含 `system-rounded`）、Page Width（Regular/Wide）、Block Spacing（`Classic` / `Dynamic`）、Separator Style、Cover Image 裁切与 Header/Footer 开关（Show Title / Author / `'Created with Craft'`）。
4. **Table Style Panel (`TableStylePanel`)**：选中 Table 块时激活，提供行列增删移动、Header Row/Column、隔行变色、单元格背景/文字色、边框、对齐、数字/货币/百分比格式与公式编辑。
5. **Organize Panel (`OrganizePanel`)**：自动生成可点击跳转的 **文档大纲（TOC / Outline）**（覆盖 Title/Subtitle/Heading/Page/Card），聚合当前文档内的 **Attachments 列表** 与 **Tasks 列表**，并提供 Group（`Cmd+G`）/ Ungroup / Convert to Document / Move To / Copy As / Export Selection 操作。
6. **Page Info Panel (`PageInfoPanel`)**：包含可折叠分区：Actions（Duplicate / Export / Pin / Trash）、Location（Space/Folder/External 状态）、Properties（文档属性 / Frontmatter）、Stats（`This Page` / `Full Document` / `Selection` 的词数、字符数、块数、页面数、阅读时长）、Spelling（单页拼写检查语言配置）以及 Document Review / Backups / Activity（云端快照恢复）。
7. **Comments & Backlinks (`Comments` / `MentionsView`)**：Comments 侧栏管理内联评论与 `@` 成员讨论；Backlinks（`@Links To This Page`）同时呈现在检查器与页面底部，支持全部展开/折叠及按字母序、引用数、创建时间排序。

#### (e) 视图与专项功能

1. **Calendar & Daily Notes**：`CraftCalendarUI` 提供月视图日历（`LukiMonthCalendarView`）、`Jump To Day`、`Open Today`（`Opt+Cmd+N`）、任意日期 Daily Note（基于可配置的 `Daily Note Template`）、未完成任务顺延（`Move Uncompleted Tasks to Today`），并通过 macOS `EventKit` 联动系统日历生成会议笔记。
2. **Global Tasks 视图**：`CraftTasksUI` 提供 `Inbox`、`All Tasks`、`Overview / Upcoming`、`Docs With Tasks`、`Pinned Docs`、`From Reminders`（Apple Reminders 导入）及 `Logbook`（已完成/已取消归档），支持排期/截止日/提醒/来源文档徽章、重复规则（Daily / Weekly / Monthly / Yearly / After Completion）与已完成任务显示样式（`Strikethrough` / `Faded` / `None`）。
3. **Tags 浏览器**：集中展示 `#tag` 与 `#parent/child` 树状结构、置顶标签、按标签筛选块/文档，以及 `TagRules` 忽略规则管理。
4. **Templates 模板库**：内置 **84** 个官方模板（分属 **10** 个目录：`Collect Everything`、`Documentation`、`Friends And Family`、`HR and People Teams`、`Meetings`、`People of Craft`、`Personal`、`Self-Improvement`、`Students`、`Teams`）+ 自定义用户模板文件夹 + Daily Note 模板绑定；禁止将 Daily Note 直接转为模板。
5. **9 种导出目标与多源导入**：
   - **导出**：Markdown（`.md`，含 Flavour 与语法细节选项，提示附件不包含在内）、TextBundle（`.textbundle`，打包 `text.markdown` + `info.json` + `assets/`）、PDF（支持 Dark Mode / 字号 / A4 或 US Letter 或 Dynamic 纸张 / 背景 / 页码 / 水印）、MS Word（`.docx`）、HTML、RTF、Plain Text、Image（Fit/Landscape/Portrait/Square）、E-mail（格式化 HTML 邮件）以及 macOS 原生 Print。
   - **导入**：Markdown、TextBundle、Plain Text、CSV（转为 Collection）、Evernote、Notion、Google Docs、Readwise、Apple Reminders。
6. **Preferences / Settings (`Cmd+,`)**：涵盖 Profile/Account、Touch ID / Passcode 应用锁、Appearance & Sound（Light/Dark/System、Accent Color、12 种应用图标、减弱透明/动画、音效触感、字体大小）、Advanced / Editor（默认字体、默认页宽、块间距、已完成任务外观、Date Badges、Shortcut Hints、打开外链方式、启动恢复标签与窗口、语言拼写、AI Assistant 配置、API & MCP Servers、External Locations）。
7. **URL Scheme & App Intents**：支持 `craftdocs://open?blockId=...` 与 `craftdocs://opensettings?path=...` 深链协议、4 个系统 App Extensions 以及 **36 个 Apple Shortcuts App Intents**（`extract.actionsdata`）。
8. **XT_Carft 的本地优先与 Agent-Native 差异化优势**：原版 Craft 虽在 Settings 中预留了 MCP Servers 配置，但核心数据仍闭源绑定于 Craft Cloud 或独立 JSON 文件夹；而 **XT_Carft** 已原生内置本地回环 **Axum MCP/HTTP 服务器**（`127.0.0.1:27124`，Streamable HTTP + SSE + REST `/api/v1/*`，9 个 MCP 工具 + Bearer Token 鉴权 + `db:blocks-changed` 实时热同步前端 TipTap）以及 **纯 Rust 256 维多语言向量 RAG + SQLite FTS5 trigram RRF 混合检索**，在单机可编程性与 AI Agent 原生协同方面已超越原版基线。

#### (f) 交互微行为

1. **左侧悬停抓手与实时插入指示线**：鼠标悬停任意块时显示左侧控制簇（抓手 + 块动作菜单）；拖拽过程中显示高亮插入线（`DropIndicatorInsertState`），支持上下移动、缩进或拖入 Page/Card/Daily Note。
2. **选中文本悬浮工具栏（`MacFormatPopover`）**：文本选区触发紧凑悬浮格式条，集成了加粗、斜体、删除线、行内代码、9 色高亮 + Hue 拾色器、超链接编辑、块链接插入、行内公式与行内评论。
3. **多块选择与底部批量操作栏（`v2MultiSelectionBottomAreaView`）**：支持跨块拖选、`Shift+Click`、`Shift+Up/Down` 与双击 `Cmd+A`（首次全选块内文本，第二次全选页面全部块）；选中多块后底部弹出批量工具条，支持 Group（`Cmd+G`）、批量修改样式/颜色/布局、批量完成/取消任务、复制、移动与删除，并展示已选块数量。
4. **键盘导航与块选中模式**：`Up/Down` 跨块平滑移动光标；`Enter` 分裂新块（空列表项回车退出列表）；`Shift+Enter` 块内软换行；`Tab`/`Shift+Tab` 调整缩进层级；块选中模式下 `Space` 在下方新建块、`Return` 进入文本编辑、`Cmd+Right`/`Opt+Cmd+Right`/`Cmd+Enter` 进入子页面或切换 Toggle、`Cmd+Left`/`Cmd+[` 返回上级；两段式 `Esc`（先从编辑态退至块选中态，再取消选中）。
5. **专注模式（`Cmd+.`）**：隐藏侧边栏、检查器与非必要窗口装饰，将文档画布居中。
6. **Card → 子页面 Hero 缩放转场**：点击卡片或子页面块触发平滑缩放展开动画，顶部同步更新面包屑与返回按钮。
7. **内联计算器（Inline Solver）与音效触感**：选中数学算式、单位换算、货币或时区时弹出内联计算建议；任务完成与拖拽落盘时提供轻量音效、触控板反馈及庆祝粒子动效（`ConfettiView`）。

---

## Part 2: 与 `/Users/axiaotuo/Desktop/XT_Carft` 现有实现的逐项差距对比 (R2 & R3)

> **标注规范说明（已按 M2–M6 实测与验收结果完成最终核对）**：
> - **`XT_Carft 现状`**：统一使用 `已实现`、`部分实现`、`未实现` 三个精确标签（严格对照 `Craft.app v3.7.1` 原版条目功能域判定：`已实现` 表示当前条目能力完整对标；`部分实现` 表示 R3 单机核心能力已完整实现并验证通过，仅保留原版桌面外围/皮肤/联网子项；`未实现` 仅存在于 `Out-of-Scope` 条目）。
> - **`R3 范围分类`**：统一使用 `单机本地必补`、`单机本地可选增强`、`联网/多人协作（本次不强求）`。
> - **`目标里程碑`**：映射至 `PROJECT.md` 里程碑（`已基线达标`、`M2`、`M3`、`M4`、`M5`、`Out-of-Scope`；跨里程碑协作项以逗号分隔，如 `M2, M4`）。
> - **`整改验证状态`**：M1 初始基线为 `已基线达标`（`9` 项）、`待整改`（`65` 项）、`不纳入本次单机整改`（`23` 项）；M6 核验终态已将全部 `65` 项 `待整改` 更新为 **`已验证通过`**（`待整改 = 0`）。

### (a) 应用菜单与快捷键 (`a1`–`a19`)

| 编号与功能项 | Craft.app (v3.7.1) 行为与交互/快捷键细节 | XT_Carft 现状 | XT_Carft 代码证据与差距说明 | R3 范围分类 | 目标里程碑 | 整改验证状态 |
|---|---|---|---|---|---|---|
| **a1. 原生 macOS 应用菜单栏 (`tauri::menu`)** | 完整 9 组 Catalyst 菜单栏（`Craft` / `File` / `Edit` / `Insert` / `Format/Style` / `View` / `Navigate/Go` / `Window` / `Help`） | 已实现 | `src-tauri/src/menu.rs:25-550`（9 组 macOS 原生菜单 `MENU_ACTION_SPECS` 54 项 + `build_app_menu` + `handle_menu_event` 派发 53 项 `menu:action` 与 `window.close`）；`src-tauri/src/lib.rs:486-492`；`src/App.tsx:20-362,423-444`；单测 `menu::tests`、`tests/views_tabs.test.mjs:1491`；E2E `tier1_ui_features.test.mjs` FA10 | 单机本地必补 | M2 | 已验证通过 |
| **a2. `Craft` 菜单：偏好设置 (`Cmd+,`) 与账号/锁定** | `Preferences… (Cmd+,)`、`About`、`Check for Updates…`、`Switch Account`、`Lock Craft with Touch ID / Passcode` | 部分实现 | `src-tauri/src/menu.rs:27-32,378-386`（`About XT Craft`、`app.settings` `Cmd+,`）；`src/hooks/useGlobalShortcuts.ts:240-242`；`src/App.tsx:99-105`；`src/components/ui/SettingsModal.tsx:229-807`；挂接于 `AppShell.tsx:255`、`Inspector.tsx`、`DocumentPageView.tsx:196`；单测 `inspector_settings.test.mjs:913-1002`；E2E FA14。（`Switch Account` / `Check for Updates` / `Touch ID` 属 `e16` Out-of-Scope） | 单机本地必补 | M5 | 已验证通过 |
| **a3. `File` 菜单：新建文档 (`Cmd+N`)、文件夹、Daily Note (`Opt+Cmd+N`)、模板新建** | `Cmd+N` 新建文档、`Opt+Cmd+N` 今日 Daily Note、New Folder、New Document from Template | 已实现 | `src/hooks/useGlobalShortcuts.ts:108-110,122-123,157-159,204-206`（`Cmd+N`, `Opt+Cmd+N`, `Opt+Shift+Cmd+N`, `Shift+Cmd+N`）；`src-tauri/src/menu.rs:35-57`；`src/App.tsx:107-131`；`src/components/canvas/CalendarView.tsx:116-274`（`openOrCreateDailyNoteForDate`）；`src/components/ui/TemplatePickerModal.tsx:28-307`；单测 `views_tabs.test.mjs:1416`；E2E FA8/FA9/FA10 | 单机本地必补 | M4 | 已验证通过 |
| **a4. `File` 菜单：多标签页管理 (`Cmd+T`, `Cmd+W`, `Shift+Cmd+T`, `Cmd+1..9`, `Ctrl+Tab`)** | 新建标签 (`Cmd+T`)、关闭标签 (`Cmd+W`)、恢复关闭标签 (`Shift+Cmd+T`)、切换标签 (`Cmd+1..9` / `Ctrl+Tab`) | 已实现 | `src/components/layout/TabBar.tsx:12-219`；`src/store/useAppStore.ts:260-262,293-310`（`openTab`, `closeTab`, `reopenClosedTab`, `switchTab`）；`src/hooks/useGlobalShortcuts.ts:91-99,160-182,196-212`（`Cmd+T`, `Cmd+W`, `Shift+Cmd+T`, `Cmd+1..9`, `Ctrl+Tab`, `Shift+Cmd+[/]`）；`src-tauri/src/menu.rs:59-75`；`src/App.tsx:133-143`；E2E FA10 | 单机本地必补 | M4 | 已验证通过 |
| **a5. `File` 菜单：导出 (`Export As…`) 与导入 (`Import Docs and Notes`)** | 9 种导出（MD/TextBundle/PDF/HTML/Print/DOCX/RTF/Plain/Image/Email）及多源导入 | 部分实现 | `src-tauri/src/markdown.rs:2410,3216,3302`（`serialize_page_to_markdown`, `render_page_to_html`, `rewrite_markdown_for_textbundle`）；`src-tauri/src/db.rs:1347,1364,5794,5847`；`src-tauri/src/lib.rs:260-281,422-445`；`src-tauri/src/menu.rs:77-105`；`src/App.tsx:145-203`；`src/components/layout/TopBar.tsx:623-676`；`src/components/layout/AppShell.tsx:258-506`；`src/styles/globals.css:117+`；E2E FA12。（DOCX/RTF/Image/Email 属 `e11`，多源导入属 `e13`） | 单机本地必补 | M2, M5 | 已验证通过 |
| **a6. `File` 菜单：复制 Deeplink (`Opt+Cmd+L`) 与 Show in Finder** | 复制块/页面 Deeplink（`Opt+Cmd+L` / `Opt+Shift+Cmd+L`）及 Show in Finder | 部分实现 | `src/components/layout/TopBar.tsx:47-56,252-266,680-703`（`buildCraftDeeplink`, `buildMarkdownDeeplink`, `Opt+Cmd+L`, `Opt+Shift+Cmd+L`）；`src/hooks/useGlobalShortcuts.ts:111-113,128-130,379-399`；单测 `views_tabs.test.mjs:1237-1340`。（Deeplink 复制已验证通过；`Show in Finder` 桌面可选操作未实装） | 单机本地可选增强 | M4 | 已验证通过 |
| **a7. `File` 菜单：全局 Quick Entry (`Shift+Cmd+Space` / `Shift+Cmd+N`)** | 后台全局热键唤起悬浮快速记录面板，`Shift+Cmd+Enter` 写入 Daily Note，`Esc` 关闭 | 未实现 | `src-tauri/src/lib.rs`、`src/hooks/useGlobalShortcuts.ts` 无系统级全局热键插件或独立 Quick Entry 悬浮面板（保持 Out-of-Scope） | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **a8. `Edit` 菜单：撤销/重做、无格式粘贴 (`Shift+Cmd+V`)、`Copy As…`** | `Cmd+Z`/`Shift+Cmd+Z`、`Shift+Cmd+V` 无格式粘贴、`Copy As…` (Markdown/HTML/RTF/Plain) | 部分实现 | `src-tauri/src/menu.rs:420-431`（原生 Undo/Redo/Cut/Copy/Paste/SelectAll）；`src/components/editor/CraftBlockEditor.tsx:641-657`（`Shift+Cmd+V` 纯文本粘贴）；`src/components/layout/TopBar.tsx:58-124,229-250,623-643`（`Copy As Markdown / HTML / Plain Text`）；单测 `views_tabs.test.mjs:1238`。（`Copy As RTF` 属 `e11`；另注 Craft Edge Case #9 多类型剪贴板粘贴时弹出 `Select preferred import method` 选择器未单独弹窗，`handlePaste` 于 `CraftBlockEditor.tsx:763-837` 优先识别 `file` 剪贴项后回退至 ProseMirror 富文本/纯文本粘贴） | 单机本地必补 | M2, M4 | 已验证通过 |
| **a9. `Edit` 菜单：多块选择、移动与组织 (`Group Cmd+G` / `Ungroup` / `Convert to Document`)** | `Select All/Above/Below/Deselect All`、块上下移动/移至新文档 (`Ctrl+Cmd+N`)、`Group (Cmd+G)`/`Ungroup` | 已实现 | `src/components/editor/extensions/CraftMultiSelectPlugin.ts:18-246`（双击 `Cmd+A`、`Shift+Up/Down`）；`src/components/editor/MultiBlockBar.tsx:38-274`；`src/lib/editorBridge.ts:2193-2411`（`groupBlocksIntoCardInEditor`）；`src/components/editor/CraftBlockEditor.tsx:735-759,1039-1058,1361-1409`（`Cmd+G`, `Shift+Click`）；`src/components/editor/BlockDragHandle.tsx`；单测 `editor_parity.test.mjs`；E2E FA7 | 单机本地必补 | M3 | 已验证通过 |
| **a10. `Edit` 菜单：页内查找与替换 (`Cmd+F`)** | `Cmd+F` 页内深度查找（含嵌套子卡片计数 `[0] matches`）与替换 | 已实现 | `src/components/editor/FindReplaceBar.tsx:26-447`（`collectFindMatches`, `CraftFindHighlightPlugin`, 匹配计数 `[idx/total]`、大小写切换、单个与全部替换）；`src/components/editor/CraftBlockEditor.tsx:443-456,999-1009,1840-1849`（`Cmd+F` / `Opt+Cmd+F`）；`src-tauri/src/menu.rs:108-112`；`src/App.tsx:205-211`；E2E FA7 | 单机本地必补 | M3 | 已验证通过 |
| **a11. `Edit` 菜单：评论与提醒 (`Shift+Cmd+M`, `Remind Me…`)** | 添加/查看评论 (`Shift+Cmd+M`)、设置系统提醒 (`Remind Me…`) | 未实现 | `src/components/editor/CraftBlockEditor.tsx`、`src/components/layout/Inspector.tsx` 无评论线程与系统提醒模块（保持 Out-of-Scope） | 联网/多人协作（本次不强求） | Out-of-Scope | 不纳入本次单机整改 |
| **a12. `Insert` 菜单与快捷键** | `Shift+Enter`/`Shift+Space` 插块、`Shift+Cmd+K` 块链接、`Shift+Cmd+S` 日程/分割线、`Cmd+I` 插入面板；覆盖所有块/媒体/日期/模板 | 已实现 | `src-tauri/src/menu.rs:120-191,434-451`（12 项 `insert.*` 原生菜单）；`src/App.tsx:225-248`；`src/hooks/useGlobalShortcuts.ts:183-191,225-227`（`Shift+Cmd+K`, `Cmd+I`, `Shift+Cmd+S`, `Opt+Shift+Cmd+S`, `Shift+Cmd+D`）；`src/components/editor/CraftBlockEditor.tsx:1060-1200`；`tests/views_tabs.test.mjs:1416,1491`；E2E FA4/FA6/FA10 | 单机本地必补 | M2, M3, M4 | 已验证通过 |
| **a13. `Format / Style` 菜单与快捷键** | `Cmd+B/I/U`、`Shift+Cmd+C/E/B`、`Ctrl+1..6` (Title→Caption)、`Opt+Cmd+C/V` 复制/粘贴样式、`Opt+Cmd+T` / `Opt+Shift+Cmd+T` 任务完成/取消 | 已实现 | `src-tauri/src/menu.rs:193-258,454-475`；`src/App.tsx:237-272`；`src/components/editor/CraftBlockEditor.tsx:659-733,1238-1282`（`Ctrl+1..6`, `Shift+Cmd+B`, `Opt+Cmd+C/V`, `format.bold/italic/underline/strike/code/highlight/clear`）；`CraftEquationBlock.tsx:370+`（`Mod-Shift-e`）；`CraftTaskItem.tsx:547+`（`Opt+Cmd+T`, `Opt+Shift+Cmd+T`）；`Inspector.tsx`；E2E FA3/FA5/FA7 | 单机本地必补 | M2, M3 | 已验证通过 |
| **a14. `View` 菜单：侧边栏 (`Cmd+\`)、检查器 (`Opt+Cmd+I`)、专注模式 (`Cmd+.`) 与缩放** | `Cmd+\` 侧边栏、`Opt+Cmd+I` 检查器、`Cmd+.` 专注模式、`Cmd++/-/0` 缩放、Tab Bar 显隐、Open/Close All Toggles | 部分实现 | `src-tauri/src/menu.rs:260-283,478-485`；`src/App.tsx:274-296`；`src/hooks/useGlobalShortcuts.ts:125-127,163-165,228-233`（`Cmd+\`, `Opt+Cmd+I`, `Cmd+.`, `Shift+Cmd+L`）；`CraftBlockEditor.tsx:1283-1290` & `Inspector.tsx`（`Open/Close All Toggles`）。（单机核心视图控制已验证通过；视图缩放 `Cmd++/-/0` 与隐藏 Tab Bar 开关未实装） | 单机本地必补 | M2, M4 | 已验证通过 |
| **a15. `Navigate / Go` 菜单：Quick Open (`Cmd+O`)、历史 (`Cmd+[`/`]`)、视图直达 (`Opt+Cmd+1..5`)** | `Cmd+O` Quick Open、`Cmd+[`/`]` & `Cmd+←/→` 历史/进出、`Opt+Cmd+Enter` 开链接、`Opt+Cmd+1..5` 视图切换 | 部分实现 | `src/hooks/useGlobalShortcuts.ts:137-151,213-218,234-239`（`Cmd+O`, `Cmd+K`, `Shift+Cmd+F`, `Cmd+[/]`, `Opt+Cmd+1..5`）；`src/components/layout/QuickSearchModal.tsx:397-673`；`src-tauri/src/menu.rs:285-338`；`src/App.tsx:298-342`；E2E FA10。（`Opt+Cmd+←/→`、`Opt+Cmd+Enter` 未单独绑定） | 单机本地必补 | M4 | 已验证通过 |
| **a16. `Window` 菜单 (`Cmd+1..9`, `Ctrl+Tab`, `Float on Top`, `New Window`)** | `Cmd+1..9` / `Ctrl+Tab` / `Shift+Cmd+[`/`]` 切换标签、`Float Window on Top`、`New Window`、`Full Screen` | 部分实现 | `src-tauri/src/menu.rs:340-345,502-508`（`Minimize`, `Maximize`, `window.close` `Shift+Cmd+W`, `Bring All to Front`）；`src/hooks/useGlobalShortcuts.ts:91-99,160-182,196-202`（`Cmd+1..9`, `Ctrl+Tab`, `Ctrl+Shift+Tab`, `Shift+Cmd+[/]`）；`TabBar.tsx`。（`Float on Top` 与 `New Window` 属 `b12` Out-of-Scope） | 单机本地必补 | M2, M4 | 已验证通过 |
| **a17. `Help` 菜单：快捷键速查 (`Opt+Cmd+,`)、Markdown 快捷键与界面提示角标** | 分类快捷键弹窗 (`Opt+Cmd+,`)、Markdown 速查表、界面快捷键提示开关 (`showKeyboardShortcutHints`) | 已实现 | `src/components/ui/ShortcutsModal.tsx:40-355`（62 条目含快捷键分类与 Markdown 语法规则、`filterShortcutCatalog`、`showShortcutHints` 开关）；`src/hooks/useGlobalShortcuts.ts:134-136`（`Opt+Cmd+,`）；`src-tauri/src/menu.rs:347-352`；`src/App.tsx:344-350`；`src/styles/globals.css:110`（`html[data-shortcut-hints="false"] .craft-shortcut-hint`）；`DocumentPageView.tsx:576-580`；`TopBar.tsx`/`Sidebar.tsx`/`TabBar.tsx`/`QuickSearchModal.tsx`；单测 `inspector_settings.test.mjs:1003`；E2E FA14 | 单机本地必补 | M5 | 已验证通过 |
| **a18. 任务排期快捷键 (`Shift+Cmd+S`, `Opt+Shift+Cmd+S`, `Shift+Cmd+D`)** | 快速排期 (`Shift+Cmd+S`)、排期到今天 (`Opt+Shift+Cmd+S`)、设截止日 (`Shift+Cmd+D`) | 已实现 | `src/hooks/useGlobalShortcuts.ts:114-116,186-191,415-437`（`Shift+Cmd+S`, `Opt+Shift+Cmd+S`, `Shift+Cmd+D`）；`src/components/editor/CraftBlockEditor.tsx:1201-1237`；`src/components/editor/extensions/CraftTaskItem.tsx:334-420,598+`；E2E FA5 | 单机本地必补 | M3, M4 | 已验证通过 |
| **a19. Markdown 块级与行内输入规则** | `# `–`#### `、`- `/`1. `、`[]`/`[x]`/`[-]`、`+ `、`>` 与竖线引文前缀、```` ``` ````、`..-`/`.--`/`---`/`=--`、`===`、`$$`、`==`/`::` | 已实现 | `CraftToggleBlock.tsx:17,160+`（`+ `）；`CraftTaskItem.tsx:537+`（`[] `/`[x] `/`[-] `）；`CraftDivider.ts:28-51`（`..-`/`.--`/`---`/`=--`）；`CraftPageBreakBlock.tsx:10,59-84`（`===`）；`CraftEquationBlock.tsx:206,356`（`$$ ` 与 `$$...$$`）；`CraftBlockEditor.tsx:110-119,328-355,405-407`（`#`–`###`, `-`/`*`, `1.`, `>`, ```` ``` ````, `==...==`）；单测 `editor_parity.test.mjs`；E2E FA3/FA4/FA5 | 单机本地必补 | M3 | 已验证通过 |

---

### (b) 工作区与导航 (`b1`–`b17`)

| 编号与功能项 | Craft.app (v3.7.1) 行为与交互/快捷键细节 | XT_Carft 现状 | XT_Carft 代码证据与差距说明 | R3 范围分类 | 目标里程碑 | 整改验证状态 |
|---|---|---|---|---|---|---|
| **b1. 多空间切换与新建空间 (Space Switcher & Create Space)** | 切换个人/团队/外部空间；自定义空间名称、图标与访问设置 | 部分实现 | `src/components/layout/Sidebar.tsx:698-782`、`src/store/useAppStore.ts`、`src-tauri/src/db.rs:885-943` 维持本地多空间切换与新建（2 字母徽章+渐变）；自定义图标选择器与单空间设置保持 Out-of-Scope | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **b2. 共享空间与团队空间 (Shared / Team Spaces & Invites)** | 共享空间、团队空间、成员列表与邮件邀请 | 未实现 | `src/components/layout/Sidebar.tsx`、`src-tauri/src/db.rs` 仅支持纯本地单机空间（保持 Out-of-Scope） | 联网/多人协作（本次不强求） | Out-of-Scope | 不纳入本次单机整改 |
| **b3. 外部本地 / iCloud 文件夹空间 (External Local Locations)** | 挂载本地空文件夹或 iCloud Drive 目录为独立本地工作区 | 未实现 | `src/components/layout/Sidebar.tsx`、`src-tauri/src/db.rs` 统一存储于应用数据目录 `xt_craft.db`（保持 Out-of-Scope） | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **b4. 左侧边栏核心导航 (`All Docs`, `Daily Notes`, `Starred`, `Trash`)** | 侧边栏展示全部文档、每日笔记、星标、废纸篓及统计角标，`Cmd+\` 显隐 | 已实现 | 基线达标保持（`src/components/layout/Sidebar.tsx:543-613`、`src/hooks/useGlobalShortcuts.ts:231-233`；M4 保持兼容并增强计数角标） | 单机本地必补 | 已基线达标 | 已基线达标 |
| **b5. 左侧边栏 `Unsorted` 视图与根目录未归档文档 (`folderId === null`)** | 提供 `Unsorted` 分区且在工作区树中完整可见未归入文件夹的根目录文档 | 已实现 | `src/store/useAppStore.ts:191+`（`selectUnsortedRootDocuments`）；`src/components/layout/Sidebar.tsx:413-416,560-566`（`Unsorted` 分区与根目录未归档文档列表及右键菜单）；`src/components/canvas/DocumentGridView.tsx:121-130`；`src-tauri/src/db.rs:265-341`；单测 `frontend.test.mjs:874`；E2E FA1 | 单机本地必补 | M2, M4 | 已验证通过 |
| **b6. 左侧边栏 `Calendar`, `Tasks`, `All Tags`, `Templates` 入口** | 侧边栏独立导航入口：日历、全局任务（含今日任务数徽章）、全部标签、模板库 | 已实现 | `src/components/layout/Sidebar.tsx:420-437,574-598`（`Calendar`, `Tasks` 含 `tasksBadgeCount`, `Tags`, `Templates`）；`src/components/layout/AppShell.tsx:132-200`；E2E FA5/FA6/FA8/FA9 | 单机本地必补 | M4 | 已验证通过 |
| **b7. 左侧边栏 `Home`, `Imagine / AI`, `Shared with Me`, `Shared Content`** | `Home` 聚合页、`Imagine` 云端 AI 对话、`Shared with Me` 与 `Shared Content`（Secret Link 发布列表） | 未实现 | `src/components/layout/Sidebar.tsx` 未实现上述云端/聚合入口（保持 Out-of-Scope） | 联网/多人协作（本次不强求） | Out-of-Scope | 不纳入本次单机整改 |
| **b8. 左侧边栏分区自定义（重排与显隐开关）** | `Customize Left Sidebar`：拖拽调整分区顺序或隐藏不需要的侧边栏分组 | 已实现 | `src/components/layout/Sidebar.tsx:54-206,260-347,615-631`（`moveSidebarSection`, `toggleSidebarSectionHidden`, `getVisibleOrderedSidebarSections`, `xt-craft:sidebar-prefs:v1` 持久化）；单测 `views_tabs.test.mjs` | 单机本地可选增强 | M4 | 已验证通过 |
| **b9. 嵌套文件夹树与 CRUD（展开状态持久化、图标/排序）** | 无限嵌套文件夹、展开折叠、重命名、新建子目录、删除、自定义图标/描述与拖拽排序 | 部分实现 | `src-tauri/src/models.rs:602`（`AppSettingsDto.expanded_folder_ids`）；`src/store/useAppStore.ts:713,824-827,854`（展开态持久化至 SQLite `app_settings`）；`src/components/layout/FolderTreeItem.tsx:101`；`src-tauri/src/db.rs:944-1229`。（嵌套 CRUD 与展开持久化已验证通过；文件夹拖拽重排未实装） | 单机本地可选增强 | M4 | 已验证通过 |
| **b10. `All Docs` 视图布局切换 (Grid / List / Waterfall) 与排序/隐藏 Daily Notes** | 支持 Grid / List / Waterfall 切换、6 维排序及隐藏 Daily Notes 开关 | 已实现 | `src/components/canvas/DocumentGridView.tsx:46-77,100-103,197-204`（`GridLayoutMode`: `grid`/`list`/`waterfall`；`GridSortMode`: `updated`/`title`/`blocks`；`hideDailyNotes` 过滤）；单测 `views_tabs.test.mjs`；E2E FA8 | 单机本地可选增强 | M4 | 已验证通过 |
| **b11. 多标签栏 (`TabBar`: `Cmd+T`, `Cmd+W`, `Shift+Cmd+T`, `Cmd+1..9`, `Ctrl+Tab`)** | 原生标签栏，支持新建/关闭/恢复标签、数字与 `Ctrl+Tab` 切换、显隐与启动恢复 | 已实现 | `src/components/layout/TabBar.tsx:12-219`；`src/store/useAppStore.ts:260-262,293-310`；`src/hooks/useGlobalShortcuts.ts:91-99,160-182,196-212`；`src/components/layout/AppShell.tsx:215`；单测 `views_tabs.test.mjs`；E2E FA10 | 单机本地必补 | M4 | 已验证通过 |
| **b12. 多窗口、标签拖出独立窗口与窗口置顶 (`Float on Top`)** | `New Window`、`Open Selection in New Window`、拖拽标签分离窗口、`Float Window on Top` | 未实现 | `src-tauri/tauri.conf.json:14-28`、`src-tauri/src/lib.rs` 仅配置单一 `"main"` 窗口（保持 Out-of-Scope） | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **b13. 专注模式 (`Cmd+.`)、窗口顶栏自动隐藏与演示模式** | `Cmd+.` 一键隐藏外围导航与检查器聚焦文档；Presentation Mode 与 `Cmd++/-/0` 缩放 | 部分实现 | `src/store/useAppStore.ts:286-287,693`（`focusMode`, `toggleFocusMode`）；`src/hooks/useGlobalShortcuts.ts:228-230`（`Cmd+.`）；`src/components/layout/AppShell.tsx:236-249`；`Sidebar.tsx:636`；`TabBar.tsx:52-54`；`TopBar.tsx:733-767`；E2E FA10。（专注模式已实现并验证；Presentation Mode 与顶栏自动隐藏未实装） | 单机本地必补 | M4 | 已验证通过 |
| **b14. 前进后退历史栈 (`Cmd+[`/`]`) 与多级子页面面包屑路径** | `Cmd+[`/`]` 前进后退，顶栏可点击 `Space / Folder / Page / Card L1 / L2` 面包屑层级 | 已实现 | 基线达标保持（`src/components/layout/TopBar.tsx:202-225,351-451`、`src/store/useAppStore.ts:332-334`、`useGlobalShortcuts.ts`、`DocumentPageView.tsx`） | 单机本地必补 | 已基线达标 | 已基线达标 |
| **b15. Quick Open (`Cmd+O`) 与空结果直建文档 (`"Create [query]"`)** | `Cmd+O` 模糊速搜文档/文件夹/Daily Notes/视图/最近打开，空命中提供 `"Create [query]"` | 已实现 | `src/components/layout/QuickSearchModal.tsx:36-193,515-625`（`Cmd+O` `quick-open` 模式、`filterQuickJumpTargets` 视图与文件夹跳转、`buildQuickOpenCreateLabel` `"新建文档「query」"`、`navigateQuickJumpView`）；单测 `views_tabs.test.mjs:1237-1414`；E2E FA10 | 单机本地必补 | M4 | 已验证通过 |
| **b16. 空间全文检索与语义搜索 (`Hybrid` / `FTS5` / `256d Vector RAG`)** | 空间级关键词与语义搜索、深链跳转定位块并高亮 | 已实现 | 基线达标保持（`QuickSearchModal.tsx:454-509`、`db.rs:1495-2579`、`vector.rs`、`localVector.ts`；M6-P2 `T5-01` 加固多跳嵌套与删除祖先隔离） | 单机本地必补 | 已基线达标 | 已基线达标 |
| **b17. 页内查找与替换 (`Cmd+F` FindReplaceBar)** | `Cmd+F` 当前文档（含嵌套卡片）深度查找、匹配计数 `[0] matches`、上下跳转与替换 | 已实现 | `src/components/editor/FindReplaceBar.tsx:26-447`；`src/components/editor/CraftBlockEditor.tsx:443-456,999-1009,1840-1849`；E2E FA7 | 单机本地必补 | M3 | 已验证通过 |

---

### (c) 编辑器与块类型 (`c1`–`c21`)

| 编号与功能项 | Craft.app (v3.7.1) 行为与交互/快捷键细节 | XT_Carft 现状 | XT_Carft 代码证据与差距说明 | R3 范围分类 | 目标里程碑 | 整改验证状态 |
|---|---|---|---|---|---|---|
| **c1. 文本样式体系 (6 级排版: `Title`/`Subtitle`/`Heading`/`Strong`/`Body`/`Caption`)** | 6 级排版层级（`24/22/20/18/15/13px`，`PageStyles/default.css:84-123`） | 已实现 | 基线达标保持（`src/types/block.ts:31-37`、`src/lib/stylePresets.ts:129-141`、`src/styles/editor.css`、`src/lib/editorBridge.ts`；M3 已补齐 `Ctrl+1..6` 绑定见 `a13`） | 单机本地必补 | 已基线达标 | 已基线达标 |
| **c2. 块装饰 (`Focus` 左侧竖线 & `Block` 圆角底色框)** | `decorations: {"focus": 1}` 与 `{"block": 1}` 装饰样式，支持与块颜色组合 | 已实现 | 基线达标保持（`src/types/block.ts:75`、`src/components/editor/extensions/CraftBlockAttributes.ts`、`src/styles/editor.css`、`SlashCommandMenu.tsx`） | 单机本地必补 | 已基线达标 | 已基线达标 |
| **c3. 列表：无序 (`Bullet`) 与有序 (`Numbered` 含自定义起始编号)** | 无序列表、有序列表（支持 `userDefinedListNumber` 自定义起始编号）与嵌套缩进 | 部分实现 | `CraftBlockEditor.tsx:110-119,335-362` 完整支持无序/有序列表与缩进；`userDefinedListNumber` 保持 Out-of-Scope | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **c4. 待办/任务列表 (`Todo` 三态 `open`/`done`/`cancelled` + Schedule/Deadline)** | 三态复选（`- [ ]` / `- [x]` / `- [-]`）、`Opt+Cmd+T`/`Opt+Shift+Cmd+T`、排期/截止日期徽章、重复规则与完成样式联动 | 部分实现 | `src/components/editor/extensions/CraftTaskItem.tsx:58-210,334-420,479-620`（三态 `open`/`done`/`cancelled`、`scheduleDate`/`deadlineDate`/`completedAt` 徽章与快捷键）；`src/types/block.ts:43,125-128,151-154`；`src-tauri/src/db.rs:5115-5215`；`TasksView.tsx:131-152`（`completedTaskStyle` 联动）；E2E FA5。（三态/排期/截止/完成样式已验证通过；任务重复规则 Recurrence 未实装） | 单机本地必补 | M3, M4 | 已验证通过 |
| **c5. 折叠列表 (`Toggle List` `+ ` 嵌套子块与全部展开/折叠)** | `+ ` 或 `/toggle` 创建可折叠容器块，支持嵌套子块与单个/全局展开折叠 | 已实现 | `src/components/editor/extensions/CraftToggleBlock.tsx:17-317`（`+ ` `InputRule`、嵌套子块、折叠计数器）；`src/lib/editorBridge.ts:290-1290,2412-2439`（`setAllTogglesOpenInEditor`）；`SlashCommandMenu.tsx:199-219`；`Inspector.tsx`；E2E FA4 & `T5-05`/`T5-12` | 单机本地必补 | M3 | 已验证通过 |
| **c6. 嵌套子页面与卡片 (`5` 种 Card Layouts + `6` 种 Card Styles)** | 子页面与卡片支持 `card.wide` / `card.large` / `card.small.right` / `card.small.small.right` / `card.subtle` 5 种布局与 6 种风格 | 部分实现 | `src/components/editor/extensions/CraftCardBlock.tsx:34-55,197-470,680-686`（5 种 `cardLayout`: `wide`/`large`/`small-right`/`mini-right`/`subtle`）；`src/lib/stylePresets.ts:251-368`（7 套 `CARD_COVER_THEMES` + `CARD_LAYOUT_OPTIONS`）；`Inspector.tsx:1649+`；E2E FA2/FA13。（5 布局与主题封面已验证通过；`Booklet`/`Collage`/`Emoji Cloud` 专项风格皮肤未实装） | 单机本地必补 | M3, M5 | 已验证通过 |
| **c7. 分割线 (`4` 档线宽 + `Line`/`Doodle`/`Washi` 样式) 与分页符 (`Page Break ===`)** | `..-` / `.--` / `---` / `=--` 4 档粗细 + 3 种样式 + `===` 打印/PDF 分页符 | 部分实现 | `src/components/editor/extensions/CraftDivider.ts:12-52`（`..-` `extralight`, `.--` `light`, `---` `regular`, `=--` `strong` 4 档线宽）；`src/components/editor/extensions/CraftPageBreakBlock.tsx:12-86`（`===` 与 `/pagebreak`）；`src/styles/globals.css:117+` & `src/styles/editor-parity.css:151+`（`@media print` 分页）；E2E FA3/FA4。（4 档线宽与分页符已验证通过；`Doodle`/`Washi` 线条装饰未实装） | 单机本地必补 | M3 | 已验证通过 |
| **c8. 代码块 (`38` 种语言、`19` 种语法主题、HTML/Mermaid 预览)** | 38 种 TreeSitter 语言（`languages.json`）、19 种语法主题（`themes.json`）、Copy 与 Split/Preview | 部分实现 | `CraftCodeBlock.tsx` 维持 13 种语言与亮/暗语法主题；M3 补充 `editor.isEditable` 只读守卫；其余语言与主题保持 Out-of-Scope | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **c9. TeX 数学公式 (`Equation` 块级 & 行内 `$$...$$`)** | 块级公式 (`/formula`) 与行内公式 (`$$...$$`, `Shift+Cmd+E`) 渲染与报错提示 | 已实现 | `src/components/editor/extensions/CraftEquationBlock.tsx:159-390`（块级 `CraftEquationBlock` & 行内 `CraftInlineEquation`）；`src/components/editor/extensions/texRenderer.ts:757+`（`renderTexToMathML` 零网络 MathML 渲染与错误提示）；`SlashCommandMenu.tsx:273-300`；`SelectionBubbleMenu.tsx`；单测 `editor_parity.test.mjs:576`；E2E FA4 | 单机本地必补 | M3 | 已验证通过 |
| **c10. Mermaid 流程图块与纯文本代码片段 (`Mermaid` / `Plaintext`)** | 实时 Mermaid 图表渲染与分栏编辑预览（`CraftMermaidLiveView`） | 已实现 | `src/components/editor/extensions/CraftMermaidBlock.tsx:232+`；`src/components/editor/extensions/mermaidRenderer.ts:810+`（`renderMermaidToSvg` 支持 flowchart/sequence/mindmap/pie 零网络渲染与分栏预览）；`SlashCommandMenu.tsx:302-322`；单测 `editor_parity.test.mjs:604`；E2E FA4 | 单机本地必补 | M3 | 已验证通过 |
| **c11. 原生交互表格 (`Table` + 表头/对齐/填充色/排序 + `22` 项公式函数)** | 交互式表格，表头行/列、隔行变色、填充色、对齐、格式、排序、列宽调整及 `SUM`/`AVERAGE`/`COUNT`/`MIN`/`MAX`/`ABOVE` 等公式 | 已实现 | `src/components/editor/extensions/CraftTableBlock.tsx:645+`；`src/lib/formula.ts:20-1157`（表头行/列、隔行变色、填充色与字色、对齐、5 格数值格式、列宽拖拽、升/降序排序含公式行重映射、`SUM`/`AVERAGE`/`COUNT`/`COUNTA`/`MIN`/`MAX`/`MEDIAN`/`PRODUCT`/`ABS`/`INT`/`ROUND`/`SIGN`/`IF` + `ABOVE`/`BELOW`/`LEFT`/`RIGHT` + `PI`/`E`/`TRUE`/`FALSE`）；`Inspector.tsx:1823-2142`；单测 `editor_parity.test.mjs:530` & `inspector_settings.test.mjs:750,1397,1889`；E2E FA4 & `T5-08` | 单机本地必补 | M3, M5 | 已验证通过 |
| **c12. 结构化集合数据库 (`Collections`: Table / Gallery / Kanban + `13` 种属性)** | `object`/`objectList` 多视图数据库、筛选、多排序、分组、13 种字段与汇总计算 | 未实现 | `src/types/block.ts`、`CraftBlockEditor.tsx`、`src-tauri/src/db.rs` 无结构化 Collection 引擎（保持 Out-of-Scope） | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **c13. 媒体块：图片 (`Fill`/`Fit`/裁切/Unsplash/AI) 与视频 (`Video`)** | 图片多尺寸/裁切/本地文件持久化、Unsplash/AI 生图与内联视频播放 | 部分实现 | `src-tauri/src/db.rs:5646-5792`（`save_local_asset_record`, `read_local_asset_record`）；`src/components/editor/extensions/CraftImageBlock.tsx:31-485`（`asset://` 本地存储引用、`objectFit` Fill/Fit 切换、3 档宽度）；`CraftBlockEditor.tsx:779-815,858-902`；E2E FA4/FA12。（图片本地落盘与 Fill/Fit 已验证通过；裁切、Video 块与联网 Unsplash/AI 生图未实装） | 单机本地必补 | M2, M3 | 已验证通过 |
| **c14. 文件附件块 (`File` 扩展名图标 + 本地存储 + 预览)** | 拖入/插入任意本地文件生成文件块（带扩展名图标与预览） | 已实现 | `src/components/editor/extensions/CraftFileBlock.tsx:11-360`（`validateUploadFile` 0 字节拦截、`extractFileExtensionBadge`、本地资产存储与下载预览）；`src/components/editor/CraftBlockEditor.tsx:763-922`（非图片拖放/粘贴生成 `craftFile`）；`src-tauri/src/db.rs:5646-5792`；E2E FA4 & `T2-FA12-04`。（另注 Craft Edge Case #9 多类型剪贴板粘贴弹窗未单独实现，`handlePaste` 优先识别 `file` 类型后回退富文本/纯文本） | 单机本地必补 | M2, M3 | 已验证通过 |
| **c15. 手绘涂鸦 (`/sketch`) 与在线白板 (`/whiteboard`)** | 原生涂鸦画布与依赖服务端同步的 `CraftWhiteboard.app` | 未实现 | `src/types/block.ts`、`CraftBlockEditor.tsx` 无涂鸦或白板画布（注：本行同时归组了单机本地可选子项 `/sketch` 涂鸦与联网子项 `/whiteboard` 在线白板，整行统一保留在 Out-of-Scope） | 联网/多人协作（本次不强求） | Out-of-Scope | 不纳入本次单机整改 |
| **c16. 智能链接 (`URL / Smart Link`: Text ↔ Preview ↔ Card ↔ Embed)** | 粘贴 URL 抓取摘要并支持 4 种链接形态切换 | 未实现 | `CraftBlockEditor.tsx` 仅支持标准行内超链接 `Link`（保持 Out-of-Scope） | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **c17. 行内富文本格式、`9` 种高亮色 + 自定义拾色器、行内公式/块链接** | Bold/Italic/Strike/Code、9 色高亮 + Hue 拾色器、行内公式、行内块链接、行内评论 | 部分实现 | `src/components/editor/SelectionBubbleMenu.tsx:31-107,120-780`（粗/斜/下划线/删除线/代码、7 字色、9 种自适应高亮色、外链、行内公式、行内块链接）；`src-tauri/src/markdown.rs:256-787,1696-2409`；`src/lib/persistence.ts:1223-2187`；E2E FA7/FA12。（9 色高亮、行内公式/块链接与 Markdown 无损导出已验证通过；自定义 HSB/RGB 拾色器及行内评论 `a11` 未实装） | 单机本地必补 | M2, M3 | 已验证通过 |
| **c18. `@` / `[[` 块链接、页面提及与日期徽章 (`Date Badges`)** | 输入 `@`/`[[` 弹出文档/子页面/块/日期（`Today`/`Tomorrow`/`Yesterday`/Date Picker）自动补全并生成引用徽章 | 已实现 | `src/components/editor/WikiLinkMenu.tsx:74-650`（`[[` / `@` / `Shift+Cmd+K` 自动补全页面/块/日期并排除当前块自身）；`src/components/editor/extensions/CraftWikiLink.tsx:29-350`（`CraftWikiLink` & `CraftDateBadge`）；`src-tauri/src/db.rs:4186-4625`（`block_links` 索引提取与 `get_backlinks_record`）；E2E FA6 & `T2-FA6-02` | 单机本地必补 | M2, M3 | 已验证通过 |
| **c19. `#tag` / `#parent/child` 胶囊标签与 `:` Emoji 选择器** | 行内 `#tag` 与 `#parent/child` 胶囊（遵循 `TagRules` 忽略纯数字与 hex 色值）+ `:` Emoji 触发 | 部分实现 | `src/components/editor/extensions/CraftTagHighlighter.ts:18-140`（`#tag`/`#parent/child` 胶囊与 `TagRules` 过滤）；`src-tauri/src/db.rs:5217-5485`（`extract_valid_tags_from_str`、`list_all_tags_record`）；`src/lib/persistence.ts:2627-2795`；`src/components/canvas/TagsView.tsx`；单测 `editor_parity.test.mjs:641` & `frontend.test.mjs:771,1953`；E2E FA6。（`#tag` 与 `TagRules` 已验证通过；`:` Emoji 选择器未实装） | 单机本地必补 | M2, M3 | 已验证通过 |
| **c20. 斜杠 (`/`) 命令菜单 (`14` 个 `g-*` 分组、二级子菜单与完整块覆盖)** | 覆盖全量块、日期、任务排期、对齐、字体与动作的 `/` 菜单（`Right`/`Left` 进出子菜单） | 已实现 | `src/components/editor/SlashCommandMenu.tsx:59-930`（6 大分组 34 项 `/` 命令：基础排版/列表引用/高级块 Table+Formula+Mermaid+PageBreak/代码媒体 File+4 档分割线/日期引用/装饰对齐清除格式，支持拼音/中英文筛选与键盘导航）；E2E FA4/FA7 | 单机本地必补 | M3 | 已验证通过 |
| **c21. 后端统一 Block 数据模型与 MCP/Markdown/SQLite 同步契约** | `BlockDataModel` 统一树结构，UI/IPC/MCP/Markdown 读写保持无损一致 | 已实现 | `src-tauri/src/db.rs:157-202`（`app_settings`、`block_links`、`templates`、`assets` 4 张新表）；`src-tauri/src/models.rs:595-750`；`src-tauri/src/lib.rs:283-446`（13 项新 IPC）；`src-tauri/src/markdown.rs`；`src/types/block.ts:11-411`；`src/lib/persistence.ts`；单测 `frontend.test.mjs:600,1057`；E2E Tier 1–2 Backend (`56+60`) & Tier 5 (`T5-01`..`T5-12`) | 单机本地必补 | M2 | 已验证通过 |

---

### (d) 右侧样式检查器 (`d1`–`d12`)

| 编号与功能项 | Craft.app (v3.7.1) 行为与交互/快捷键细节 | XT_Carft 现状 | XT_Carft 代码证据与差距说明 | R3 范围分类 | 目标里程碑 | 整改验证状态 |
|---|---|---|---|---|---|---|
| **d1. 右侧检查器多标签页架构 (`Insert`, `Style`, `Theme`, `Table Style`, `Organize`, `Page Info`)** | 右侧栏按上下文切换多个独立检查器标签页（`v2BlockDetailsSideControlsMac_*`） | 已实现 | `src/components/layout/Inspector.tsx:115-122,1160-1225`（ARIA `tablist`/`tab`/`tabpanel` 4 主标签页 `Style`/`Insert`/`Organize`/`Info`，并在 `Style` 内按选中块上下文动态展开 Card Style / Table Style / Divider Weight 子面板）；单测 `inspector_settings.test.mjs:779`；E2E FA13 | 单机本地必补 | M5 | 已验证通过 |
| **d2. `Insert` 面板 (可点击/拖拽的块、媒体、模板插入目录)** | 分类陈列所有文本样式、列表、卡片、公式/表格/集合/媒体/模板，支持点击或拖拽插入及目标位置切换 | 部分实现 | `src/components/layout/Inspector.tsx:2480-2710`（`Insert` 标签页分类块/媒体/日期/模板目录 + 废纸篓只读禁用）；E2E FA13。（全量点击插入目录已验证通过；从检查器拖拽至画布与 `Before/After` 插入位切换未实装） | 单机本地必补 | M5 | 已验证通过 |
| **d3. `Style` 面板：文本层级、装饰、对齐、列表、`Toggle`、颜色与样式复制** | 6 级排版、Focus/Block、4 种对齐、4 种列表（含 Toggle）、颜色与 Copy/Paste Style (`Opt+Cmd+C/V`) | 已实现 | `src/components/layout/Inspector.tsx:176-198,1227-1648,2143+`（6 级文本层级、Focus/Block 装饰、4 对齐、4 列表含 `toggle`、7 语义色、Copy/Paste Format、Clear Formatting、非文本块防误改与 Atom `NodeSelection` 同步）；单测 `inspector_settings.test.mjs:1239,1522`；E2E FA13 | 单机本地必补 | M5 | 已验证通过 |
| **d4. `Style` 面板：卡片外观、`5` 种 Card Layouts 与 `6` 种 Card Visual Styles** | 块转卡片 (`Cmd+Shift+G`)、5 种 Card Layouts、6 种 Card Styles、自定义封面图与图标 | 部分实现 | `src/components/layout/Inspector.tsx:1649-1822`（5 种 `cardLayout`、7 种 `CARD_COVER_THEMES`、8 快捷图标、转卡片）；`src/components/editor/extensions/CraftCardBlock.tsx:34-55,197-470`；`src/lib/stylePresets.ts:251-370`；E2E FA2/FA13。（5 布局与 7 主题已验证通过；6 种专项视觉皮肤见 `c6`） | 单机本地必补 | M3, M5 | 已验证通过 |
| **d5. `Style` 面板：Auto Style (AI 一键排版)** | `MacStylePanel_SectionAutoStyle` AI 自动优化页面排版 | 未实现 | `src/components/layout/Inspector.tsx` 无云端 AI 自动排版入口（保持 Out-of-Scope） | 联网/多人协作（本次不强求） | Out-of-Scope | 不纳入本次单机整改 |
| **d6. `Theme / Page Style` 面板：字体 (`Rounded`)、背景预设 (`101` 套) 与自定义样式** | 4 种字体（含 `system-rounded`）、101 套内置主题预设、Solid/Gradient/Image 背景与保存自定义样式 | 部分实现 | `src/lib/stylePresets.ts:30-127,390-599`（4 字体含 `Rounded`、16 套 `CRAFT_THEME_PRESETS`、6 套 `PAGE_BACKDROP_PRESETS`、`Your Styles` 自定义预设 CRUD）；`src/styles/tokens.css:55` & `globals.css:106`；`Inspector.tsx:1227-1648`；单测 `inspector_settings.test.mjs:541-628`；E2E FA13。（4 字体、16 套预设与 `Your Styles` 已验证通过；非原版 101 套及背景图模糊） | 单机本地必补 | M5 | 已验证通过 |
| **d7. `Theme / Page Style` 面板：页面宽度、块间距 (`Classic`/`Dynamic`)、封面与页眉页脚** | Regular/Wide 宽度、`Classic`/`Dynamic` 块间距、分割线样式、自定义封面图、Show Author/Footer | 部分实现 | `src/lib/stylePresets.ts:372-389`（`Classic`/`Dynamic` 块间距）；`src/styles/editor.css:494-536`；`Inspector.tsx:1227-1648`（`standard`/`wide` 页宽、`showCoverBand`/`showSubtitleMeta` 开关、`设为默认页面样式`）；`DocumentPageView.tsx:594`；E2E FA13。（页宽/块间距/封面开关已验证通过；分割线风格切换与 `Show Author/Footer` 未实装） | 单机本地必补 | M5 | 已验证通过 |
| **d8. `Table Style` 面板 (选中表格时的行列/表头/隔行变色/单元格样式/公式)** | 选中 Table 块时自动呈现的表格属性与公式配置面板 | 已实现 | `src/components/layout/Inspector.tsx:490-556,1823-2142`（严格仅当 `selectedBlock.type === "table"` 激活，含行列增删、Header Row/Col、隔行变色、单元格选点、公式输入与 `evaluateTableFormulas` 重算、对齐、填充/字色、5 格式）；单测 `inspector_settings.test.mjs:750,1397,1889`；E2E FA4/FA13 | 单机本地必补 | M3, M5 | 已验证通过 |
| **d9. `Organize` 面板：文档大纲 (`TOC/Outline`)、附件列表、页内任务与块操作** | 自动生成可点击跳转的 TOC 大纲、当前页附件与任务清单、Group/Move/Copy As | 已实现 | `src/components/layout/Inspector.tsx:207-318,679-690,731-784,1024-1044,2711-2938`（`extractDocumentOutline` TOC 点击跳转含 `triggerSearchPulseInEditor`、`extractDocumentAttachments`、`extractDocumentTasks` 双向同步、`Expand/Collapse All Toggles`、Group/Move to Folder/Copy MD）；单测 `inspector_settings.test.mjs:629,1160`；E2E FA13 | 单机本地必补 | M5 | 已验证通过 |
| **d10. `Page Info` 面板：字数/块数/阅读时长统计 (`Stats`)、位置、属性、拼写与导出** | `This Page`/`Full Doc`/`Selection` 字数与阅读时长统计、所在空间/文件夹位置、导出操作与拼写设置 | 部分实现 | `src/components/layout/Inspector.tsx:329-422,2939-3095`（`computeDocumentStats` `This Page`/`Full Document` CJK 感知词数/字符/块数/子页数/阅读时长、Space/Folder/Breadcrumb Location、MD/HTML/TextBundle/Print PDF 导出菜单）；单测 `inspector_settings.test.mjs:630`；E2E FA12/FA13。（统计/位置/导出已验证通过；单页拼写配置与 Properties Frontmatter 未实装，云端 Backups/Activity 属 Out-of-Scope） | 单机本地必补 | M5 | 已验证通过 |
| **d11. `Comments & Reactions` 评论侧栏** | 评论列表、内联讨论、Resolve/Unresolve、`@` 提及与表情回应 | 未实现 | `Inspector.tsx`、`src-tauri/src/db.rs` 无多人评论系统（保持 Out-of-Scope） | 联网/多人协作（本次不强求） | Out-of-Scope | 不纳入本次单机整改 |
| **d12. `Backlinks` 反向链接面板与页底 `@Links To This Page`** | 检查器与文档底部展示引用当前页面的全部来源块，支持展开折叠与排序 | 已实现 | `src-tauri/src/db.rs:4354-4625`（`get_backlinks_record`）；`src/components/layout/Inspector.tsx:656-677,3096+`（Info 标签页 Backlinks）；`src/components/canvas/DocumentPageView.tsx:113-126,300-325,741-840`（可折叠 `@Links To This Page` 页底 + `recent`/`title` 排序 + 点击跳转）；单测 `inspector_settings.test.mjs:808,896`；E2E FA6/FA13 | 单机本地必补 | M2, M5 | 已验证通过 |

---

### (e) 视图与专项功能 (`e1`–`e19`)

| 编号与功能项 | Craft.app (v3.7.1) 行为与交互/快捷键细节 | XT_Carft 现状 | XT_Carft 代码证据与差距说明 | R3 范围分类 | 目标里程碑 | 整改验证状态 |
|---|---|---|---|---|---|---|
| **e1. Daily Notes 今日笔记自动创建与 `Opt+Cmd+N` 快捷键** | 打开/自动创建今日 Daily Note（套用默认 Daily Note 模板） | 已实现 | `src/components/canvas/CalendarView.tsx:116-274`（`openOrCreateDailyNoteForDate` 自动套用 `dailyNoteTemplateId` 模板变量）；`src/hooks/useGlobalShortcuts.ts:122-123`（`Opt+Cmd+N`）；`src/lib/persistence.ts:3098+`（年敏感 `findDailyNoteForDate`）；`src/store/useAppStore.ts`（`ensureTodayDailyNote` 年敏感对齐）；单测 `views_tabs.test.mjs` & `frontend.test.mjs:1953`；E2E FA8 & `T5-07`/`T5-10` | 单机本地必补 | M4 | 已验证通过 |
| **e2. `Calendar` 日历视图 (月视图网格、任意日期笔记、未完成任务顺延)** | `LukiMonthCalendarView` 月历、按任意日期查看/创建日记、日任务聚合与 `Move Uncompleted Tasks to Today` | 已实现 | `src/components/canvas/CalendarView.tsx:62-765`（周一始 6×7 月历网格、`Jump To Today`、任意日期 Daily Note 打开/新建、当日任务聚合、`Move Uncompleted Tasks to Today`）；单测 `views_tabs.test.mjs`；E2E FA8 | 单机本地必补 | M4 | 已验证通过 |
| **e3. 日历 Apple EventKit 会议日程集成** | 显示系统日历日程、`Create new Event Note` 与 `Open in Calendar` | 未实现 | `src-tauri/Cargo.toml` 无 EventKit 原生系统日历桥接（保持 Out-of-Scope） | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **e4. 全局 `Tasks` 视图 (`Inbox` / `Upcoming` / `All Tasks` / `Docs With Tasks` / `Logbook`)** | 全局聚合工作区任务、排期/截止日编辑、今日任务角标、重复规则与已完成外观设置 | 部分实现 | `src-tauri/src/db.rs:5115-5215`（`list_all_tasks_record`）；`src/components/canvas/TasksView.tsx:59-498`（`Inbox` / `Today & Upcoming` / `All Tasks` / `Docs With Tasks` / `Logbook` 5 标签页、三态切换、排期/截止日内联编辑、跳转源块）；`Sidebar.tsx:420-437,580-586`（今日任务角标）；`SettingsModal.tsx:663-700`（`completedTaskStyle`）；E2E FA5。（核心聚合视图/排期/状态/样式联动已验证通过；重复规则 Recurrence 与系统提醒未实装） | 单机本地必补 | M2, M4 | 已验证通过 |
| **e5. Apple Reminders 提醒事项导入 (`From Reminders`)** | 从 macOS 提醒事项同步/导入待办 | 未实现 | `src-tauri/Cargo.toml` 无 Reminders 集成（保持 Out-of-Scope） | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **e6. 标签系统 (`#tag`, `#parent/child`, `Tags` 浏览视图, `TagRules`)** | 行内 `#tag` / `#parent/child` 胶囊、全局 `All Tags` 视图、置顶标签与忽略纯数字/hex 颜色规则 | 已实现 | `src/components/editor/extensions/CraftTagHighlighter.ts:18-140`；`src-tauri/src/db.rs:5217-5485`（`list_all_tags_record`）；`src/lib/persistence.ts:2627-2795`；`src/components/canvas/TagsView.tsx:124-529`（`#tag` 与 `#parent/child` 分级树、每空间置顶标签、搜索筛选、跳转源块）；单测 `views_tabs.test.mjs:999`；E2E FA6 | 单机本地必补 | M2, M3, M4 | 已验证通过 |
| **e7. 模板系统 (`84` 个内置模板 + 自定义用户模板 + `Daily Note Template`)** | 模板浏览库（84 内置/10 分类）、保存当前页为模板、从模板新建文档、指定 Daily Note 模板 | 部分实现 | `src-tauri/src/db.rs:4629-4960`（`templates` 表、7 个内置入门模板 `seed_builtin_templates_if_missing`、CRUD 与 `create_page_from_template_record`）；`src/components/canvas/TemplatesView.tsx:22-715`（Daily Note/Trash 保存守卫、`history` 回溯、变量替换）；`src/components/ui/TemplatePickerModal.tsx:28-307`；`SettingsModal.tsx:733-761`（Daily Note 模板绑定）；单测 `views_tabs.test.mjs:1107`；E2E FA9。（内置 7 个入门模板而非原版 84 个） | 单机本地必补 | M2, M4 | 已验证通过 |
| **e8. 废纸篓 (`Trash` 软删除、恢复、清空 + 已删除文档只读保护)** | 软删除、恢复、清空，且已移入废纸篓的文档在恢复前处于只读状态 | 已实现 | `src/components/canvas/DocumentPageView.tsx:93-111,261-268,602-730`（废纸篓只读横幅、`resolveRestoreTargetId` 整树恢复、禁用图标/标题/副标题输入）；`CraftBlockEditor.tsx:251-255,971-976`（`canEdit = isActiveLayer && !isTrashed`）；`CraftCalloutBlock.tsx`/`CraftCodeBlock.tsx`/`CraftToggleBlock.tsx` `isEditable` 守卫；`src-tauri/src/db.rs:362-390,706-860,1300-1346`（祖先废纸篓校验与 `empty_trash`）；单测 `frontend.test.mjs:956,2517` & `inspector_settings.test.mjs:794-912`；E2E FA2 & `T5-02`/`T5-03`/`T5-11` | 单机本地必补 | M2, M5 | 已验证通过 |
| **e9. 导出 — Markdown (`.md` + 剪贴板，含下划线/高亮/颜色/新块无损导出)** | 完整无损 Markdown 导出（高亮、下划线、颜色、Todo 三态、Toggle、Table、公式、Mermaid、PageBreak） | 已实现 | `src-tauri/src/markdown.rs:1696-2714`（无损序列化下划线/高亮/颜色/三态 Todo/Toggle 含 `secondaryText`/Table/Equation 含行内/Mermaid/File/PageBreak/`[[link]]`/`#tag`/`dateBadge`）；`src/lib/persistence.ts:1223-1817`；`src-tauri/src/db.rs:1347`；单测 `frontend.test.mjs:600,1953`；E2E FA12 & `T5-05`/`T5-06` | 单机本地必补 | M2 | 已验证通过 |
| **e10. 导出 — `TextBundle` (`.textbundle`), `HTML`, `PDF` 与原生打印 (`Cmd+P`)** | 打包资源文件夹的 `.textbundle`、独立 `.html`、分页 `.pdf` 及 macOS 原生打印 | 已实现 | `src-tauri/src/db.rs:5794-5920`（`export_page_html_record`, `export_page_textbundle_record` 含 `text.md`、`info.json` 与 `assets/`）；`src-tauri/src/markdown.rs:3216-3350`；`src-tauri/src/lib.rs:422-445`；`AppShell.tsx:258-353`；`TopBar.tsx:651-676`；`Inspector.tsx:3043-3095`；`src/styles/globals.css:117+`（`@media print` + `Cmd+P`）；E2E FA12 | 单机本地必补 | M2, M5 | 已验证通过 |
| **e11. 导出 — `DOCX`, `RTF`, `Plain Text`, `Image`, `E-mail`** | Word OOXML (`.docx`)、RTF、纯文本、长图导出与格式化 HTML 邮件 | 未实现 | `TopBar.tsx`、`src-tauri/Cargo.toml` 未集成 DOCX/RTF/长图/邮件导出（注：剪贴板 `Copy As Plain Text` 已在 `a8` 补齐，文件导出保持 Out-of-Scope） | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **e12. 导入 — Markdown (`.md`/`.markdown`/`.txt` 文件与粘贴导入)** | 解析 Markdown 文件或剪贴板文本生成块树（含标题/列表/代码块/Callout/卡片） | 已实现 | 基线达标保持（`markdown.rs:781-1695` 与 `persistence.ts:1818-2187` 在 M2/M6 已同步扩展支持 Toggle/Table/Equation/Mermaid/File/PageBreak/Tri-state Todo/`dateBadge`/行内样式无损导入；单测 `markdown::tests` & `frontend.test.mjs:600,1953`） | 单机本地必补 | 已基线达标 | 已基线达标 |
| **e13. 导入 — `TextBundle`, `CSV`, `Evernote`, `Notion`, `Google Docs`, `Readwise`** | 多平台外部笔记与数据导入 | 未实现 | `DocumentGridView.tsx` 仅支持 Markdown 导入（注：本行同时归组了本地可选子项 `TextBundle`/`CSV` 导入与联网外部导入 `Evernote`/`Notion`/`Google Docs`/`Readwise`，整行统一保留在 Out-of-Scope） | 联网/多人协作（本次不强求） | Out-of-Scope | 不纳入本次单机整改 |
| **e14. 应用偏好设置 (`Settings / Preferences Cmd+,`) 与 SQLite `app_settings` 持久化** | 主题/默认字体/页宽/块间距/已完成任务外观/快捷键角标/Daily Note 模板等持久化设置 | 部分实现 | `src-tauri/src/db.rs:157-161,4051-4185`（`app_settings` 表与 `get_app_settings_record`/`update_app_settings_record` 边界校验）；`src-tauri/src/models.rs:597-635`；`src/components/ui/SettingsModal.tsx:229-807`；`src/store/useAppStore.ts:811-860`；单测 `inspector_settings.test.mjs:962`；E2E FA14 & `T5-09`。（主题/强调色/默认字体页宽块间距/完成任务外观/快捷键角标/Daily Note 模板已落库验证；12 应用图标、音效触感与 External Locations 不纳入） | 单机本地必补 | M2, M5 | 已验证通过 |
| **e15. 快捷键速查弹窗 (`Opt+Cmd+,`) 与 UI 快捷键提示角标开关** | 分类快捷键面板 + Markdown 语法速查 + 界面提示角标开关 | 已实现 | `src/components/ui/ShortcutsModal.tsx:40-355`；`src/hooks/useGlobalShortcuts.ts:134-136`；`src/styles/globals.css:110`；`DocumentPageView.tsx:576-580`；`TopBar.tsx`/`Sidebar.tsx`/`TabBar.tsx`/`QuickSearchModal.tsx`；单测 `inspector_settings.test.mjs:1003`；E2E FA14 | 单机本地必补 | M5 | 已验证通过 |
| **e16. Touch ID / Passcode 应用锁、Craft 云账号、订阅与 AI Credits** | 账号体系、Pro 订阅、Touch ID 锁与云端 AI 额度 | 未实现 | `Sidebar.tsx`、`AgentMcpModal.tsx` 无账号/云订阅与生物识别锁定逻辑（注：本行同时归组了本地可选子项 `Touch ID / Passcode` 应用锁与联网子项 `Craft 云账号/订阅/AI Credits`，整行统一保留在 Out-of-Scope） | 联网/多人协作（本次不强求） | Out-of-Scope | 不纳入本次单机整改 |
| **e17. URL Scheme (`craftdocs://`), `36` 项 Apple Shortcuts App Intents 与系统扩展** | 深链跳转、Shortcuts 意图及 Share/Widget 系统扩展 | 未实现 | `src-tauri/tauri.conf.json`、`src-tauri/src/lib.rs` 未注册系统扩展与 OS URL Scheme 路由（注：`a6` 已支持生成并复制 `craftdocs://open?blockId=...` 链接文本；系统级协议注册与 Shortcuts Intents 保持 Out-of-Scope） | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **e18. 本地附件资产存储 (`<app_data_dir>/assets/` 替代 inline base64 DataURL)** | 独立本地资产目录与索引元数据，支持大图片/附件完整读写与导出打包 | 已实现 | `src-tauri/src/db.rs:193-202,5646-5792`（`assets` 表、`<app_data_dir>/assets/` 目录落盘与 `save_local_asset_record`/`read_local_asset_record`）；`src-tauri/src/lib.rs:388-420`；`CraftFileBlock.tsx`、`CraftImageBlock.tsx`（`asset://`）、`CraftBlockEditor.tsx:763-922`；E2E FA4/FA12 | 单机本地必补 | M2 | 已验证通过 |
| **e19. 本地 Agent MCP Server (`127.0.0.1:27124`, 9 工具) 与 256d 向量 RAG** | Craft 仅提供 MCP 客户端接入配置；XT_Carft 内嵌回环 MCP/REST 服务与纯 Rust 本地向量语义检索 | 已实现 | 基线达标保持（`src-tauri/src/mcp.rs`、`vector.rs`、`db.rs`、`src/components/layout/AgentMcpModal.tsx`、`App.tsx:400-421`；M6-P2 `T5-07`/`T5-10` 加固 `agent_create_page` 与 Daily Note 别名语义） | 单机本地必补 | 已基线达标 | 已基线达标 |

---

### (f) 交互微行为 (`f1`–`f9`)

| 编号与功能项 | Craft.app (v3.7.1) 行为与交互/快捷键细节 | XT_Carft 现状 | XT_Carft 代码证据与差距说明 | R3 范围分类 | 目标里程碑 | 整改验证状态 |
|---|---|---|---|---|---|---|
| **f1. 左侧悬停抓手、发光插入指示线与 FLIP 拖拽重排** | 悬停左侧抓手与菜单，拖拽上下排序、列表内排序、拖入缩进或拖至卡片/侧边栏 | 部分实现 | `src/components/editor/BlockDragHandle.tsx`、`src/styles/editor.css` 维持单块与列表项指针捕获拖拽、中线发光插入指示、边缘滚动、FLIP 归位动画与块菜单；M3 补充 `onShiftSelectBlock` 与 `isEditable` 守卫；多块联合拖拽与拖入缩进保持 Out-of-Scope | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **f2. 选中文本悬浮格式化工具栏 (`MacFormatPopover` / `SelectionBubbleMenu`)** | 选中文本弹出悬浮栏：粗斜删代、9 色高亮+Hue、链接、行内块链接、行内公式、行内评论 | 部分实现 | `src/components/editor/SelectionBubbleMenu.tsx:31-107,120-780`（9 色自适应高亮、7 字色、行内公式、行内块链接触发、roving tabindex）；E2E FA7。（自定义 Hue 拾色器与行内评论 `a11` 未实装） | 单机本地必补 | M3 | 已验证通过 |
| **f3. 多块选择 (`Shift+Click`, `Shift+Up/Down`, 双击 `Cmd+A`) 与底部批量操作栏 (`MultiBlockBar`)** | 跨块多选 + 底部悬浮工具条（Group `Cmd+G`、改样式/颜色、批量完成/取消任务、复制、删除、块计数） | 已实现 | `src/components/editor/extensions/CraftMultiSelectPlugin.ts:18-246`；`src/components/editor/MultiBlockBar.tsx:38-274`；`src/components/editor/CraftBlockEditor.tsx:391-401,735-759,1361-1426`（`Shift+Click`、`Shift+Up/Down`、双击 `Cmd+A`、`Cmd+G` 成组、批量样式/颜色/待办/复制 MD/删除）；E2E FA7 | 单机本地必补 | M3 | 已验证通过 |
| **f4. 键盘导航与块选中模式 (`Up/Down`, 段落 `Tab`/`Shift+Tab`, `Esc`, `Cmd+Enter`)** | 跨块光标移动、空列表回车退出、任意段落缩进、两段式 `Esc` 退回块选中态、`Cmd+Enter` 进入卡片/切换 Toggle | 部分实现 | `src/components/editor/CraftBlockEditor.tsx:458-639`（两段式 `Esc` 进/退 `blockSelectedMode`、非列表 `Tab`/`Shift-Tab` 0–6 级缩进、`Cmd+Enter` 进卡片/切换 Toggle、Enter/方向键/IME 退出块选中态）；E2E FA3/FA4/FA7。（块选中态单按 `Space` 下方新建块未单独定制） | 单机本地必补 | M3 | 已验证通过 |
| **f5. 专注模式 (`Cmd+.` Focus Mode)** | `Cmd+.` 一键切换专注写作状态，收起侧边栏与检查器并淡化顶栏杂项 | 已实现 | `src/store/useAppStore.ts:286-287,693`；`src/hooks/useGlobalShortcuts.ts:228-230`（`Cmd+.`）；`src/components/layout/AppShell.tsx:236-249`；`Sidebar.tsx:636`；`TabBar.tsx:52-54`；`TopBar.tsx:733-767`；E2E FA10 | 单机本地必补 | M4 | 已验证通过 |
| **f6. 卡片 → 子页面 Hero 共享元素缩放转场与点击周围桌面返回 (`layoutId`)** | 点击 Card/Page 平滑缩放展开为子页面视图，支持点击周围暗化背景或 `Cmd+[` 返回 | 已实现 | 基线达标保持（`DocumentPageView.tsx:591`、`CraftCardBlock.tsx`、`motion.ts`；M6-P1 隔离 `DocumentGridView` `layoutId="grid-card-${doc.id}"` 防止卡片墙 FLY 飞越遮挡） | 单机本地必补 | 已基线达标 | 已基线达标 |
| **f7. 全局搜索深链跳转高亮脉冲 (`CSS.highlights` + `data-craft-search-pulse`)** | 从搜索跳转定位目标块并闪烁高亮匹配词 | 已实现 | 基线达标保持（`CraftBlockEditor.tsx:142-204,1315-1359`、`src/styles/editor.css`；M6-P1 于 `src/lib/editorBridge.ts:1355-1413` 新增 `createSearchPulsePlugin`/`triggerSearchPulseInEditor` 并挂载至 `CraftBlockAttributes.ts:263`，确保 `DOMObserver` 不清除标题块脉冲属性） | 单机本地必补 | 已基线达标 | 已基线达标 |
| **f8. 内联计算器 (`Inline Solver`: 算术/单位/汇率/时区)** | 选中表达式或换算文本时实时显示计算结果建议 | 未实现 | `SelectionBubbleMenu.tsx`、`CraftBlockEditor.tsx` 无内联算式识别（保持 Out-of-Scope） | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |
| **f9. 音效、触控板反馈与完成动效 (`Sound & Haptics + Confetti`)** | 任务完成、拖拽与庆祝场景的微音效、Haptic 震动与彩纸动效 | 部分实现 | `src/components/editor/extensions/CraftTaskItem.tsx` 维持完成脉冲圆环 `check-burst` 与弹簧勾选动画；无系统音效与触控板反馈（保持 Out-of-Scope） | 单机本地可选增强 | Out-of-Scope | 不纳入本次单机整改 |

---

## Part 3: 汇总统计与单机本地化整改路线图

### 3.1 基线与整改后量化汇总（共 97 项，逐行精确统计）

#### (1) 按功能维度 `(a)–(f)` 与实现现状统计（M1 基线 → M6 核验终态）

**M1 基线快照（整改前）**：

| 维度 | 总项数 | 已实现 | 部分实现 | 未实现 |
|---|---:|---:|---:|---:|
| **(a) 应用菜单与快捷键 (`a1`–`a19`)** | 19 | 0 | 8 | 11 |
| **(b) 工作区与导航 (`b1`–`b17`)** | 17 | 3 | 4 | 10 |
| **(c) 编辑器与块类型 (`c1`–`c21`)** | 21 | 2 | 9 | 10 |
| **(d) 右侧样式检查器 (`d1`–`d12`)** | 12 | 0 | 5 | 7 |
| **(e) 视图与专项功能 (`e1`–`e19`)** | 19 | 2 | 3 | 14 |
| **(f) 交互微行为 (`f1`–`f9`)** | 9 | 2 | 4 | 3 |
| **合计（M1 基线）** | **97** | **9** | **33** | **55** |

**M6 整改核验终态（当前仓库实测）**：

| 维度 | 总项数 | 已实现 | 部分实现 | 未实现 |
|---|---:|---:|---:|---:|
| **(a) 应用菜单与快捷键 (`a1`–`a19`)** | 19 | 10 | 7 | 2 |
| **(b) 工作区与导航 (`b1`–`b17`)** | 17 | 10 | 3 | 4 |
| **(c) 编辑器与块类型 (`c1`–`c21`)** | 21 | 10 | 8 | 3 |
| **(d) 右侧样式检查器 (`d1`–`d12`)** | 12 | 5 | 5 | 2 |
| **(e) 视图与专项功能 (`e1`–`e19`)** | 19 | 10 | 3 | 6 |
| **(f) 交互微行为 (`f1`–`f9`)** | 9 | 4 | 4 | 1 |
| **合计（M6 终态）** | **97** | **49** | **30** | **18** |

> 说明：终态剩余的 **`18`** 项 `未实现` 全部严格属于 `Out-of-Scope`（`23 Out-of-Scope = 5 部分实现 [b1, c3, c8, f1, f9] + 18 未实现`），**`M2`–`M5` 单机范围内 `未实现 = 0`**。终态 **`49 已实现`** = `9 已基线达标` + `40 已验证通过`；**`30 部分实现`** = `5 Out-of-Scope` + `25 已验证通过`（单机核心能力已完整实现并验证通过，仅保留原版桌面生态/皮肤/联网子项）。

#### (2) 按 R3 范围分类与 `整改验证状态` 统计

| 分类维度 | 标签值 | 条目数 |
|---|---|---:|
| **R3 范围分类** | `单机本地必补` | 70 |
| | `单机本地可选增强` | 19 |
| | `联网/多人协作（本次不强求）` | 8 |
| | **合计** | **97** |
| **整改验证状态（M1 初始）** | `已基线达标` | 9 |
| | `待整改` | 65 |
| | `不纳入本次单机整改` | 23 |
| | **合计** | **97** |
| **整改验证状态（M6 核验终态）** | `已基线达标` | 9 |
| | `已验证通过` | 65 |
| | `待整改` | 0 |
| | `不纳入本次单机整改` | 23 |
| | **合计** | **97** |

> 归组说明：`c15`（`/sketch` 与 `/whiteboard`）、`e13`（`TextBundle`/`CSV` 与 `Evernote`/`Notion`/`Google Docs`/`Readwise`）、`e16`（`Touch ID / Passcode` 与 `Craft 云账号/订阅/AI Credits`）在原表合并条目中同时包含单机本地可选子项与联网/系统子项，仍按 `联网/多人协作（本次不强求）` / `Out-of-Scope` / `不纳入本次单机整改` 整行归类，确保全表 `70 / 19 / 8 = 97` 与 `23 Out-of-Scope` 计数严格一致。

#### (3) 按目标里程碑分布统计

> 下表左半部分为**互斥主归属统计**（每条记录按其**首个/主落地里程碑**计入，总和严格等于 **97**）；右半部分为**各里程碑实际参与条目数**（含跨里程碑联合交付项，例如 `M2, M4` 同时计入 `M2` 与 `M4` 的工作清单）。

| 目标里程碑 | 主归属条目数（互斥合计 = 97） | 涉及参与总项数（含跨里程碑协作项） | 完成与验证状态 |
|---|---:|---:|---|
| `已基线达标` | 9 | 9 | `9/9 已基线达标`（`b4`, `b14`, `b16`, `c1`, `c2`, `e12`, `e19`, `f6`, `f7`） |
| `M2` | 23 | 23 | `23/23 已验证通过`（后端表结构、IPC、原生菜单、`markdown.rs` 无损化、本地资产存储） |
| `M3` | 18 | 26 | `18/18` 主归属 `已验证通过`（26 参与项全部落地：富文本与扩展块、三态 Todo、WikiLink、`#tag`、`Cmd+F`、多块选择） |
| `M4` | 14 | 24 | `14/14` 主归属 `已验证通过`（24 参与项全部落地：侧边栏补全、多标签栏、Calendar、Tasks、Tags、Templates、Focus Mode） |
| `M5` | 10 | 19 | `10/10` 主归属 `已验证通过`（19 参与项全部落地：多标签检查器、TOC/Stats/Backlinks、Trash 只读保护、PDF/打印、Settings/Shortcuts） |
| `Out-of-Scope` | 23 | 23 | `23/23 不纳入本次单机整改`（联网/多人协作 8 项 + 暂不纳入本轮的独立系统生态/可选增强 15 项；另有 4 项可选增强 `a6, b8, b9, b10` 已并入 `M4` 并 `已验证通过`） |
| **合计** | **97** | — | **`9 已基线达标 + 65 已验证通过 + 0 待整改 + 23 不纳入本次单机整改 = 97`** |

---

### 3.2 单机本地化整改路线图（`M2`–`M6` 落地与收口记录）

严格依据 `R3` 单机本地范围与 `PROJECT.md` 的接口契约，分 4 个核心工程里程碑与 1 个独立 E2E/收口里程碑推进，全程保持与 **本地 MCP Server (`127.0.0.1:27124`)** 及 **256 维向量 RAG** 的双向兼容：

1. **M2 — 后端持久化底座、原生菜单与无损导出 (`F3`–`F9`) — ✅ 已完成 (`23/23` 主归属已验证)**
   - **SQLite 新表 (`src-tauri/src/db.rs`)**：新增 `app_settings`、`block_links`（索引 `target_block_id` 与 `source_page_id`）、`templates`（含 7 个内置入门模板）、`assets`（本地附件元数据）。
   - **新增 Tauri IPC (`src-tauri/src/lib.rs` & `models.rs`)**：`get_app_settings` / `update_app_settings`、`get_backlinks`、`list_all_tasks`、`list_all_tags`、`list_templates` / `create_template` / `delete_template` / `create_page_from_template`、`save_local_asset` / `read_local_asset`、`export_page_html` / `export_page_textbundle`。
   - **原生菜单与事件总线 (`src-tauri/src/menu.rs`)**：构建 `XT Craft` / `File` / `Edit` / `Insert` / `Format` / `View` / `Navigate` / `Window` / `Help` 菜单并通过 `menu:action` 事件派发（54 项 `MENU_ACTION_SPECS`，含 53 项 `menu:action` 与 `window.close`）。
   - **Markdown 与数据安全 (`src-tauri/src/markdown.rs`)**：修复 `serialize_inline_content` 丢弃 `underline` / `highlight` / `color` 的问题，支持 `toggle` / `table` / `equation` / `mermaid` / `file` / `pagebreak` / `todo` 三态与 `#tag` / `[[link]]` / `dateBadge` 的无损导入导出；放行根目录未归档文档（`folder_id IS NULL`）与加强 Trash 保护。
2. **M3 — 编辑器富块体系、双向链接与多块选择 (`F10`–`F14`) — ✅ 已完成 (`18/18` 主归属已验证)**
   - **TipTap 扩展 (`src/components/editor/extensions/`)**：落地 `CraftToggleBlock`（`+ `）、交互式 `CraftTableBlock`（表头/对齐/填充/排序 + `src/lib/formula.ts` 公式求值与排序行重映射）、`CraftEquationBlock`（`$$` 与行内公式）、`CraftMermaidBlock`、`CraftFileBlock`、`CraftPageBreakBlock`（`===`）；升级 `CraftTaskItem` 为三态（`open`/`done`/`cancelled` + 排期/截止日）、升级分割线 4 档线宽与卡片 5 种布局。
   - **引用、标签与工具栏**：新增 `WikiLinkMenu`（`@` / `[[` / `Shift+Cmd+K` 触发页面/块/日期补全）、`#tag` / `#parent/child` 胶囊渲染；扩展 `SlashCommandMenu`（6 大分组 34 项命令）与 `SelectionBubbleMenu`（补齐 9 色自适应高亮、行内公式与行内块链接）。
   - **多块选择与页内查找**：新增跨块多选（`Shift+Click`、`Shift+Up/Down`、双击 `Cmd+A`）+ `MultiBlockBar`（`Cmd+G` 成组、批量样式/任务/删除）以及 `FindReplaceBar`（`Cmd+F`）。
3. **M4 — 工作区导航、多标签页与专项视图 (`F15`–`F19`) — ✅ 已完成 (`14/14` 主归属已验证)**
   - **侧边栏与标签栏 (`Sidebar.tsx`, `TabBar.tsx`)**：补齐 `Unsorted` 入口与根目录未归档文档展示、`Calendar` / `Tasks`（含今日角标）/ `All Tags` / `Templates` 导航与侧栏分区定制；新增 `TabBar`（`Cmd+T`/`Cmd+W`/`Shift+Cmd+T`/`Cmd+1..9`/`Ctrl+Tab`）与专注模式（`Cmd+.`）。
   - **四大单机视图**：落地 `CalendarView.tsx`（月历网格 + `Opt+Cmd+N` + 未完成任务顺延）、`TasksView.tsx`（Inbox / Today & Upcoming / All Tasks / Docs With Tasks / Logbook）、`TagsView.tsx`（分级标签树与跳转）、`TemplatesView.tsx` & `TemplatePickerModal.tsx`。
   - **Quick Open 与菜单联动**：增强 `QuickSearchModal.tsx` 支持 `Cmd+O`、视图跳转与 `"新建文档「query」"`；在 `App.tsx` 与 `useGlobalShortcuts.ts` 全量对接 `menu:action`。
4. **M5 — 多标签右侧检查器、反向链接、只读保护与设置中心 (`F20`–`F22`) — ✅ 已完成 (`10/10` 主归属已验证)**
   - **Inspector 4 主标签页 + 上下文子面板重构 (`Inspector.tsx`)**：拆分为 4 个主标签页 — `Style`（整合页面主题与块级排版，含 `Rounded` 字体、`Classic`/`Dynamic` 块间距、Copy/Paste Format，并按选中块上下文动态展开 Card 5 布局、`Table Style` 与 Divider 线宽子面板）、`Insert`（点击插块目录）、`Organize`（可点击大纲 TOC + 附件/任务清单）、`Info`（词数/块数/阅读时长 Stats + HTML/TextBundle/PDF 打印导出 + Backlinks）。
   - **页面页脚与废纸篓保护 (`DocumentPageView.tsx`)**：增加可折叠 `@Links To This Page` 反向链接页脚、修复废纸篓文档只读横幅与拦截、完善 `@media print` 样式表（支持 `===` 分页）。
   - **设置与快捷键弹窗 (`SettingsModal.tsx`, `ShortcutsModal.tsx`)**：落库 `Cmd+,` 偏好设置与 `Opt+Cmd+,` 分类快捷键速查弹窗（含可选快捷键提示角标开关）。
5. **E2E Track & M6 — 端到端验证、白盒对抗加固与文档核对闭环 (`F23`–`F24`) — ✅ 已完成**
   - **边界与对抗加固**：完成 M6 Phase 1 的 `9` 项后端边界修复（`src-tauri/src/db.rs`）与 `2` 项 UI 边界修复（`WikiLinkMenu.tsx`、`CraftFileBlock.tsx`），以及 Phase 2 Tier 5 白盒对抗加固发现的 `12` 项缺陷修复（`T5-01`..`T5-12`），新鲜 Challenger 复核确认 **`ZERO_REMAINING_GAPS`**。
   - **全量自动化测试通过（`432` 项测试，`0` 跳过/`0` 忽略）**：
     - **Rust 单元测试**：**52** 项（`db.rs`: 26, `markdown.rs`: 13, `vector.rs`: 6, `mcp.rs`: 4, `rank.rs`: 2, `menu.rs`: 1），`52/52` 通过。
     - **JS 单元测试**：**76** 项（`tests/frontend.test.mjs`: `21` + 组件/视图/检查器套组 `55` [`tests/editor_parity.test.mjs`: 21, `tests/views_tabs.test.mjs`: 15, `tests/inspector_settings.test.mjs`: 19]），`76/76` 通过。
     - **黑盒与对抗 E2E 测试 (`tests/e2e/run_e2e.mjs`)**：**302** 项 Tier 1–5（`tier1_backend_features`: 56, `tier1_ui_features`: 80, `tier2_backend_boundaries`: 60, `tier2_ui_boundaries`: 72, `tier3_cross_feature`: 18, `tier4_workflows`: 8, `tier5_adversarial`: 8）+ **2** 项 `smoke_infra` 冒烟测试 = **304** 项，全部通过。
   - **构建与静态检查**：`npm run typecheck`（`tsc --noEmit`）、`npm run build`（`vite build`）与 `npm run check:rust`（`cargo check`）全部退出码 `0`。

---

### 3.3 Craft.app 用户个人数据安全核查结论（只读核验）

- **核查基准时间**：M1 启动时间 `2026-11-26T15:21:59Z`（本地 `2026-11-26 23:21:59 +08:00`）。
- **只读 `stat -x` / `find -newermt` 实测结果**：
  - `/Applications/Craft.app`（`Modify: Tue Oct 27 00:06:31 2026`）、`Info.plist`（`Modify: Tue Oct 27 00:04:58 2026`）与 `Contents/MacOS/Craft`（`Modify: Tue Oct 27 00:07:24 2026`）：`find "/Applications/Craft.app" -newermt "2026-11-26 23:21:59"` 返回 **`0`** 个文件。
  - `~/Library/Containers/com.lukilabs.lukiapp`（`Modify: Tue Nov 17 08:18:37 2026`）、`Data`（`Modify: Mon Nov  2 20:00:59 2026`）、4 个扩展容器（`CraftNotificationExtension`、`CraftShareExtension`、`CraftWidget`、`SelectDocumentIntent`，`Modify` 均为 `2026-11-02`–`2026-11-07`）以及 `~/Library/Group Containers/group.com.lukilabs.lukiapp.share`（`Modify: Mon Nov  2 22:37:32 2026`）：可观测修改时间戳全部早于 M1 启动时间，`0` 次修改。
  - **macOS TCC / 沙盒权限透明说明**：由于 `~/Library/Containers/com.lukilabs.lukiapp/Data`（含 `com.apple.macl` 扩展属性）与 `~/Library/Group Containers/group.com.lukilabs.lukiapp.share` 受 macOS 沙盒容器 TCC 保护，非特权进程执行 `find` 递归枚举子目录时返回 `Operation not permitted`；在 macOS TCC 可观测范围内及全程静态调研操作（`AXIsProcessTrusted: false`，未注入点击或按键）下，确认用户本地 Craft 个人笔记与空间数据保持未修改状态。
