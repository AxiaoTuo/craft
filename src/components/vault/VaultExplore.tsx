import { isVaultCatalogNote } from "@/lib/vaultWorkspaceBridge";
import { updateVaultExploration, useVaultStore } from "@/store/useVaultStore";
import type { VaultEdge, VaultNote, VaultSnapshot } from "@/types/vault";
import { NoteCard } from "./VaultDesk";
import type { OpenNote } from "./VaultReader";

export const knowledgeKinds = [
  ["concepts", "概念"],
  ["playbooks", "SOP"],
  ["cases", "案例"],
] as const;

export function contentKnowledge(note: VaultNote) {
  return note.zone === "20_Knowledge" && knowledgeKinds.some(([kind]) => kind === note.subZone);
}

export function canExplore(snapshot: VaultSnapshot) {
  return snapshot.notes.some((note) => !isVaultCatalogNote(note));
}

function withinTwoHops(focus: string, edges: VaultEdge[]) {
  const reached = new Set([focus]);
  for (const direction of ["from", "to"] as const) {
    const other = direction === "from" ? "to" : "from";
    let frontier = new Set([focus]);
    for (let depth = 0; depth < 2; depth++) {
      frontier = new Set(edges.filter((edge) => frontier.has(edge[direction])).map((edge) => edge[other]));
      frontier.forEach((id) => reached.add(id));
    }
  }
  return reached;
}

export function LineageFlow({ snapshot, open }: { snapshot: VaultSnapshot; open: OpenNote }) {
  const focus = useVaultStore((state) => state.exploration.focus);
  const edges = snapshot.edges.filter((edge) => ["source_to_knowledge", "knowledge_to_output", "source_to_output"].includes(edge.kind));
  const buildColumns = (items: VaultNote[]) => [
    items.filter((note) => note.zone === "10_Sources"),
    items.filter(contentKnowledge),
    items.filter((note) => note.zone === "40_Content" || note.subZone === "thoughts"),
  ];
  const all = buildColumns(snapshot.notes.filter((note) => note.role === "content")).flat();
  const active = focus || all.find(contentKnowledge)?.id || all[0]?.id || "";
  const needsFocus = all.length > 60;
  const reachable = needsFocus || focus ? withinTwoHops(active, edges) : null;
  const columns = buildColumns(all.filter((note) => !reachable || reachable.has(note.id)));
  const positions = new Map(columns.flatMap((col, j) => col.map((note, i) => [note.id, { x: 12 + j * 300, y: 38 + i * 44 }] as const)));
  const height = Math.max(...columns.map((col) => col.length), 1) * 44 + 40;
  return (
    <section>
      <label className="vault-inline">
        聚焦笔记
        <select value={focus} onChange={(e) => updateVaultExploration({ focus: e.target.value })}>
          <option value="">{needsFocus ? "自动聚焦 · 上下游两跳" : "全部关系"}</option>
          {all.map((note) => (
            <option key={note.id} value={note.id}>
              {note.title}
            </option>
          ))}
        </select>
      </label>
      {!all.length ? (
        <p className="vault-muted">暂无血缘节点</p>
      ) : (
        <svg className="vault-graph" viewBox={`0 0 880 ${height}`} role="group" aria-label="素材、知识、产出血缘关系">
          {["素材", "知识", "产出"].map((title, i) => (
            <text key={title} x={12 + i * 300} y={20} className="vault-graph-heading">
              {title}
            </text>
          ))}
          {edges.map((edge) => {
            const from = positions.get(edge.from),
              to = positions.get(edge.to);
            return from && to ? (
              <path
                key={`${edge.from}-${edge.to}-${edge.kind}`}
                d={`M ${from.x + 240} ${from.y + 17} C ${from.x + 271} ${from.y + 17}, ${to.x - 31} ${to.y + 17}, ${to.x} ${to.y + 17}`}
                className={edge.kind === "source_to_output" ? "vault-edge direct" : "vault-edge"}
              />
            ) : null;
          })}
          {columns.flat().map((note) => {
            const p = positions.get(note.id)!;
            return (
              <foreignObject key={note.id} x={p.x} y={p.y} width={240} height={37}>
                <button className="vault-graph-node" onClick={() => open(note.id)} title={note.title}>
                  {note.title}
                </button>
              </foreignObject>
            );
          })}
        </svg>
      )}
    </section>
  );
}

export function TopicNetwork({ snapshot, open }: { snapshot: VaultSnapshot; open: OpenNote }) {
  const { networkBy: groupBy, networkGroup: group } = useVaultStore((state) => state.exploration);
  const all = snapshot.notes.filter((note) => note.role === "content");
  const members = new Map<string, Set<string>>();
  for (const note of all) {
    const keys =
      groupBy === "tag"
        ? note.tags.map((tag) => tag.split("/")[0])
        : snapshot.edges.filter((edge) => edge.kind === "moc_membership" && edge.to === note.id).map((edge) => edge.from);
    for (const key of keys) {
      const ids = members.get(key) ?? new Set<string>();
      ids.add(note.id);
      members.set(key, ids);
    }
  }
  const effective = group && members.has(group) ? group : members.keys().next().value;
  const nodes = all.filter((note) => effective && members.get(effective)?.has(note.id));
  const positions = new Map(
    nodes.map((note, i) => [
      note.id,
      {
        x: 420 + 300 * Math.cos((i * 2 * Math.PI) / nodes.length),
        y: 275 + 200 * Math.sin((i * 2 * Math.PI) / nodes.length),
      },
    ])
  );
  return (
    <section>
      <div className="vault-inline">
        <label>
          分组{" "}
          <select
            value={groupBy}
            onChange={(e) => {
              updateVaultExploration({ networkBy: e.target.value === "tag" ? "tag" : "moc", networkGroup: "" });
            }}
          >
            <option value="moc">MOC</option>
            <option value="tag">一级标签</option>
          </select>
        </label>
        <label>
          主题{" "}
          <select value={effective ?? ""} onChange={(e) => updateVaultExploration({ networkGroup: e.target.value })}>
            {!members.size && <option value="">暂无主题</option>}
            {[...members.keys()].map((key) => (
              <option key={key} value={key}>
                {snapshot.notes.find((note) => note.id === key)?.title ?? key}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!nodes.length ? (
        <p className="vault-muted">所选主题还没有笔记</p>
      ) : (
        <svg viewBox="0 0 840 550" className="vault-graph" role="group" aria-label="主题关系网络">
          {snapshot.edges
            .filter((edge) => edge.kind !== "moc_membership")
            .map((edge) => {
              const from = positions.get(edge.from),
                to = positions.get(edge.to);
              return from && to ? (
                <line key={`${edge.kind}-${edge.from}-${edge.to}`} x1={from.x} y1={from.y} x2={to.x} y2={to.y} className="vault-edge" />
              ) : null;
            })}
          {nodes.map((note) => {
            const p = positions.get(note.id)!;
            const count = note.incoming.filter((id) => positions.has(id)).length;
            const radius = 9 + 5 * Math.log2(1 + count);
            return (
              <g
                key={note.id}
                tabIndex={0}
                role="button"
                aria-label={note.title}
                className="vault-network-node"
                onClick={() => open(note.id)}
                onKeyDown={(e) => {
                  if (["Enter", " "].includes(e.key)) {
                    e.preventDefault();
                    open(note.id);
                  }
                }}
              >
                <circle cx={p.x} cy={p.y} r={radius}>
                  <title>{note.title}</title>
                </circle>
                <text x={p.x} y={p.y + radius + 16} textAnchor="middle">
                  {note.title.length > 14 ? note.title.slice(0, 14) + "…" : note.title}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </section>
  );
}

export function KnowledgeMatrix({ snapshot, open }: { snapshot: VaultSnapshot; open: OpenNote }) {
  const { matrixBy: groupBy, goldOnly: gold } = useVaultStore((state) => state.exploration);
  const notes = snapshot.notes.filter((note) => contentKnowledge(note) && (!gold || note.isUntappedGoldmine));
  const mocs = snapshot.notes.filter((note) => note.subZone === "moc");
  const members = snapshot.edges.filter((edge) => edge.kind === "moc_membership");
  const groups =
    groupBy === "moc"
      ? [
          ...mocs.map((moc) => ({
            title: moc.title,
            key: moc.id,
            notes: notes.filter((note) => members.some((edge) => edge.from === moc.id && edge.to === note.id)),
          })),
          { title: "未分组", key: "other", notes: notes.filter((note) => !members.some((edge) => edge.to === note.id)) },
        ]
      : knowledgeKinds.map(([kind, title]) => ({ key: kind, title, notes: notes.filter((note) => note.subZone === kind) }));
  return (
    <section>
      <div className="vault-inline vault-spread">
        <select aria-label="知识卡分组" value={groupBy} onChange={(e) => updateVaultExploration({ matrixBy: e.target.value })}>
          <option value="kind">按类型</option>
          <option value="moc">按 MOC</option>
        </select>
        <label className="vault-inline">
          <input type="checkbox" checked={gold} onChange={(e) => updateVaultExploration({ goldOnly: e.target.checked })} />
          仅看金矿
        </label>
      </div>
      <div className="vault-queue-grid vault-matrix">
        {groups.map((group) => (
          <section className="vault-panel" key={group.key}>
            <div className="vault-inline vault-spread">
              <h2>{group.title}</h2>
              <span className="vault-counter">{group.notes.length}</span>
            </div>
            {group.notes.length ? group.notes.map((note) => <NoteCard key={note.id} note={note} open={open} />) : <p className="vault-muted">暂无符合条件的知识卡</p>}
          </section>
        ))}
      </div>
    </section>
  );
}
