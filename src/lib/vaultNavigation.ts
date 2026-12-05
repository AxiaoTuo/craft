import type { VaultViewKind } from "@/types/vault";

export const vaultViews: Record<VaultViewKind, string> = {
  desk: "主编台",
  "all-notes": "全部文档",
  studio: "观点与产出",
  calendar: "时间线日历",
  tasks: "待办与队列",
  tags: "层级标签",
  templates: "规范模板库",
  lineage: "血缘流",
  network: "主题网络",
  knowledge: "知识矩阵",
};

const folderNames = new Map([
  ["00_Inbox", "收件箱"],
  ["10_Sources", "素材库"],
  ["10_Sources/articles", "文章与研报"],
  ["10_Sources/books", "书籍与长文"],
  ["10_Sources/media", "媒体与社交帖"],
  ["20_Knowledge", "知识卡片"],
  ["20_Knowledge/cases", "实战案例"],
  ["20_Knowledge/concepts", "概念与原理"],
  ["20_Knowledge/moc", "知识地图"],
  ["20_Knowledge/playbooks", "方法与流程"],
  ["30_Me", "我的空间"],
  ["30_Me/profile", "个人档案"],
  ["30_Me/projects", "项目索引"],
  ["30_Me/thoughts", "观点与随笔"],
  ["40_Content", "创作输出"],
  ["40_Content/drafts", "创作草稿"],
  ["40_Content/ideas", "选题池"],
  ["40_Content/published", "发布归档"],
  ["90_System", "系统资料"],
  ["90_System/archive", "历史归档"],
  ["90_System/assets", "资源附件"],
  ["90_System/scripts", "工具脚本"],
  ["90_System/templates", "笔记模板"],
  ["root", "未归档页面"],
]);

export function vaultFolderName(path: string) {
  return folderNames.get(path) ?? path.slice(path.lastIndexOf("/") + 1);
}

export function vaultFilterLabel(filter: string) {
  return filter.startsWith("tag:") ? filter.slice(4) : vaultFolderName(filter);
}

export function vaultViewTitle(view: VaultViewKind, filter?: string) {
  return filter ? vaultFilterLabel(filter) : vaultViews[view];
}
