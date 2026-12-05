import type { VaultNote, VaultSnapshot, VaultZoneEditPolicy } from "@/types/vault";

export interface VaultCalendarDayBucket {
  date: string;
  created: VaultNote[];
  updated: VaultNote[];
  published: VaultNote[];
}

export interface VaultProjectedTask {
  id: string;
  noteId: string;
  title: string;
  subtitle: string;
  category: "inbox" | "goldmine" | "idea" | "publish" | "stale";
  days: number;
  packageKey: string | null;
  prompt: string | null;
}

export interface VaultTemplateCard {
  id: string;
  name: string;
  zone: string;
  kind: "thought" | "idea" | "draft" | "knowledge" | "source" | "inbox" | "moc";
  description: string;
  filePath: string;
  directCreateKind?: "thought" | "idea" | "draft";
}

export const VAULT_STANDARD_TEMPLATES: readonly VaultTemplateCard[] = [
  {
    id: "tpl-thought",
    name: "原创观点 / 随笔",
    zone: "30_Me/thoughts",
    kind: "thought",
    description: "记录第一人称观点判断、触发场景与延伸方向（默认可写）。",
    filePath: "90_System/templates/tpl-thought.md",
    directCreateKind: "thought",
  },
  {
    id: "tpl-idea",
    name: "创作选题卡",
    zone: "40_Content/ideas",
    kind: "idea",
    description: "定义目标读者痛点、核心切入角度与公众号/小红书一鱼多吃拆分（默认可写）。",
    filePath: "90_System/templates/tpl-idea.md",
    directCreateKind: "idea",
  },
  {
    id: "tpl-draft-package",
    name: "双平台内容包（公众号 + 小红书）",
    zone: "40_Content/drafts",
    kind: "draft",
    description: "一键生成 YYYY-MM-DD-选题/{wechat.md,xhs.md,assets/} 完整创作包。",
    filePath: "90_System/templates/tpl-wechat.md",
    directCreateKind: "draft",
  },
  {
    id: "tpl-knowledge",
    name: "常青知识卡（概念 / SOP / 案例）",
    zone: "20_Knowledge",
    kind: "knowledge",
    description: "沉淀可复用的方法论、工程SOP或复盘案例，强制挂载 MOC 防止孤岛。",
    filePath: "90_System/templates/tpl-knowledge.md",
  },
  {
    id: "tpl-source",
    name: "原始素材归档",
    zone: "10_Sources",
    kind: "source",
    description: "外部文章、书籍与推文精读归档模板，通常由 inbox-triage 审批生成。",
    filePath: "90_System/templates/tpl-source.md",
  },
  {
    id: "tpl-moc",
    name: "主题导航地图（MOC）",
    zone: "20_Knowledge/moc",
    kind: "moc",
    description: "聚合某垂直领域核心概念与方法卡的索引页。",
    filePath: "90_System/templates/tpl-moc.md",
  },
  {
    id: "tpl-inbox",
    name: "收件箱快采闪念",
    zone: "00_Inbox",
    kind: "inbox",
    description: "临时缓冲区模板，支持放宽的字段约束，等待精读审批。",
    filePath: "90_System/templates/tpl-inbox.md",
  },
];

export const VAULT_CATALOG_NOTE_ID = "90_System/catalog.md" as const;

export function isVaultCatalogNote(note: Pick<VaultNote, "id">): boolean {
  return note.id === VAULT_CATALOG_NOTE_ID;
}

export function getVaultZoneEditPolicy(
  note: Pick<VaultNote, "id" | "zone" | "subZone">
): VaultZoneEditPolicy {
  if (
    isVaultCatalogNote(note) ||
    note.id === "AGENTS.md" ||
    note.id === "CLAUDE.md" ||
    note.id.startsWith("90_System/templates/")
  ) {
    return {
      zone: note.zone,
      role: "readonly",
      editableByDefault: false,
      canUnlock: false,
      label: "系统自动维护 · 永久只读",
    };
  }

  if (
    note.zone === "30_Me" ||
    (note.zone === "40_Content" && (note.subZone === "ideas" || note.subZone === "drafts"))
  ) {
    return {
      zone: note.zone,
      role: "creation",
      editableByDefault: true,
      canUnlock: true,
      label: "创作区 · 默认可写",
    };
  }

  return {
    zone: note.zone,
    role: "protected",
    editableByDefault: false,
    canUnlock: true,
    label: "沉淀区 · 默认只读（可解锁微调）",
  };
}

export function buildVaultCalendarIndex(notes: VaultNote[]): Map<string, VaultCalendarDayBucket> {
  const map = new Map<string, VaultCalendarDayBucket>();
  const ensure = (date: string): VaultCalendarDayBucket => {
    let bucket = map.get(date);
    if (!bucket) {
      bucket = { date, created: [], updated: [], published: [] };
      map.set(date, bucket);
    }
    return bucket;
  };
  const validDate = (value: string | null | undefined): value is string =>
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value);

  for (const note of notes) {
    if (isVaultCatalogNote(note)) continue;
    if (validDate(note.created)) {
      ensure(note.created).created.push(note);
    }
    if (validDate(note.updated) && note.updated !== note.created) {
      ensure(note.updated).updated.push(note);
    }
    if (validDate(note.publishedAt)) {
      ensure(note.publishedAt).published.push(note);
    }
  }
  return map;
}

export function projectVaultSnapshotToWorkspace(snapshot: VaultSnapshot): {
  contentNotes: VaultNote[];
  calendarByDate: Map<string, VaultCalendarDayBucket>;
  tasks: VaultProjectedTask[];
  templates: readonly VaultTemplateCard[];
} {
  const contentNotes = snapshot.notes.filter((note) => !isVaultCatalogNote(note));
  const byId = new Map(snapshot.notes.map((n) => [n.id, n]));
  const byPkg = new Map(snapshot.packages.map((p) => [p.key, p]));

  const tasks: VaultProjectedTask[] = [];
  const pushQueue = (
    items: VaultSnapshot["queues"]["inboxPending"],
    category: VaultProjectedTask["category"]
  ) => {
    for (const item of items) {
      const note = byId.get(item.noteId);
      if (!note) continue;
      const pkg = item.packageKey ? byPkg.get(item.packageKey) : undefined;
      tasks.push({
        id: `${category}:${item.noteId}`,
        noteId: item.noteId,
        title: pkg?.topic ?? note.title,
        subtitle:
          category === "idea"
            ? note.angle ?? note.summary
            : note.summary || note.id,
        category,
        days: item.days,
        packageKey: item.packageKey,
        prompt: item.prompt,
      });
    }
  };

  pushQueue(snapshot.queues.inboxPending, "inbox");
  pushQueue(snapshot.queues.untappedGoldmines, "goldmine");
  pushQueue(snapshot.queues.ideasToDraft, "idea");
  pushQueue(snapshot.queues.packagesToPublish, "publish");
  pushQueue(snapshot.queues.staleSeeds, "stale");

  return {
    contentNotes,
    calendarByDate: buildVaultCalendarIndex(contentNotes),
    tasks,
    templates: VAULT_STANDARD_TEMPLATES,
  };
}

export function splitTags(values: string): string[] {
  return [...new Set(values.split(/[,，\n]/u).map((tag) => tag.trim()).filter(Boolean))];
}

export function normalizeVaultBody(body: string): string {
  return body.replace(/^\r?\n/u, "");
}
