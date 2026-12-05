# XT Craft

XT Craft 是面向 Blog-Notes 的 macOS 知识库与创作工作台。主编台串起闪念与链接采集、收件箱分析、知识卡片、选题草稿和发布登记。笔记与附件存放在 Blog-Notes 目录，应用通过 Tauri IPC 读写本地文件，写入按库内的 `90_System/scripts/validate_kb.py` 校验。

## 准备

- macOS、Node.js 22 或以上、Rust stable、Xcode Command Line Tools
- 一份含有 `90_System/scripts/validate_kb.py` 的 Blog-Notes 知识库，以及可运行校验器的 `python3`
- 采集 X 或微信公众号时，准备本机 Ego Lite、`ego-browser` 和对应站点的会话。可在「Blog-Notes 设置 → 本机采集工具」配置可执行文件路径。

## 启动

在项目根目录执行：

```sh
npm ci
npm run tauri dev
```

Tauri 会启动 Vite 并打开桌面窗口。首次启动选择 Blog-Notes 目录，后续启动直接进入主编台。在「Blog-Notes 设置 → 内建 AI Agent」选择 OpenAI 兼容接口、Anthropic 或本机 Claude／Codex CLI。接口密钥只在设置中显示脱敏预览。

## 编辑、校验与同步

- 笔记可以阅读、可视化编辑或直接编辑 Markdown 源码。当前正文无法无损往返时，应用打开源码编辑。系统管理文件遵守既有只读规则。
- Inspector 提供大纲、属性、链接与校验结果。正文和属性各自提交，文件版本冲突会保留草稿并提示处理。
- 多设备之间使用 Blog-Notes 自己的 Git 仓库同步。客户端的「立即 Git 同步」操作当前挂载目录。由 Docker 或服务进程运行的旧版本可以停用该进程，将知识库目录同步到各台 Mac，再分别挂载。

## 本机 MCP

从侧栏底部或原生「Help → MCP」菜单打开连接面板。连接端点默认为 `http://127.0.0.1:27124/mcp`。端口占用时，面板显示实际分配的地址。使用支持 Streamable HTTP 的 MCP 客户端添加该地址，连接时保持 XT Craft 打开并挂载 Blog-Notes。

| 工具 | 操作 |
|---|---|
| `kb_snapshot`、`kb_search`、`kb_get_note` | 获取知识库概览、搜索、读取笔记 |
| `kb_propose_triage`、`kb_capture_note` | 生成收件箱整理提案、提交采集 |
| `kb_update_body`、`kb_update_frontmatter` | 使用读取时获得的 `contentHash` 作为 `expectedHash` 修改正文或属性 |
| `kb_derive_note` | 创建关联的观点或选题笔记 |

## 开发验证

```sh
npm run check
npm run build
npm run tauri build -- --debug --no-bundle
npm run test:e2e
```

`npm run check` 包含架构检查、TypeScript 检查、前端单测和 Rust 测试。E2E 使用已安装的 Chromium 或 Chrome，以测试夹具验证桌面界面与 IPC 交互。可通过 `XT_E2E_CHROME_BIN` 指定浏览器路径。若需额外验证本地 Blog-Notes 模板，可设置 `XT_CRAFT_SAMPLE_VAULT` 后执行 `npm run test:unit`，测试只读取模板。CI 另行验证真实 loopback MCP 连接，运行环境需允许监听本机端口。
