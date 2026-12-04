/**
 * Pure TypeScript Zero-Network Offline Mermaid-to-SVG Renderer.
 * Supports `flowchart` / `graph` (TD/TB/LR/RL/BT), `sequenceDiagram`, `mindmap`, and `pie`
 * with clean light/dark adaptive palettes and structured syntax diagnostics.
 */

export interface MermaidRenderResult {
  ok: boolean;
  svg: string;
  diagramType?: string;
  error?: string;
}

interface Palette {
  bg: string;
  nodeFill: string;
  nodeStroke: string;
  nodeText: string;
  accentFill: string;
  accentStroke: string;
  edgeStroke: string;
  labelBg: string;
  labelText: string;
  subgraphBg: string;
  subgraphStroke: string;
}

let markerRenderSeq = 0;

function hashMarkerSuffix(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  markerRenderSeq = (markerRenderSeq + 1) % 1_000_000;
  return `${hash.toString(36)}-${markerRenderSeq.toString(36)}`;
}

function getPalette(theme: "light" | "dark"): Palette {
  if (theme === "dark") {
    return {
      bg: "transparent",
      nodeFill: "#252936",
      nodeStroke: "#4C6EF5",
      nodeText: "#F4F4F6",
      accentFill: "#1E3A5F",
      accentStroke: "#2EC8FF",
      edgeStroke: "#8B95A8",
      labelBg: "#1F222A",
      labelText: "#D1D5DB",
      subgraphBg: "rgba(46, 200, 255, 0.05)",
      subgraphStroke: "rgba(46, 200, 255, 0.25)",
    };
  }
  return {
    bg: "transparent",
    nodeFill: "#FFFFFF",
    nodeStroke: "#0087FF",
    nodeText: "#1F2225",
    accentFill: "#EBF5FF",
    accentStroke: "#0087FF",
    edgeStroke: "#64748B",
    labelBg: "#F8FAFC",
    labelText: "#334155",
    subgraphBg: "rgba(0, 135, 255, 0.035)",
    subgraphStroke: "rgba(0, 135, 255, 0.22)",
  };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function estimateTextWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    // CJK characters are wider
    w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 13.5 : 7.8;
  }
  return w;
}

/* ============================================================================
   1. Flowchart / Graph Renderer
   ============================================================================ */

type FlowDir = "TD" | "TB" | "LR" | "RL" | "BT";
type NodeShape = "rect" | "round" | "stadium" | "diamond" | "circle" | "db";

interface FlowNode {
  id: string;
  label: string;
  shape: NodeShape;
  width: number;
  height: number;
  layer: number;
  order: number;
  x: number;
  y: number;
}

interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  style: "solid" | "dotted" | "thick";
  bidirectional?: boolean;
}

function parseNodeToken(raw: string): { id: string; label?: string; shape?: NodeShape } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const patterns: Array<{ regex: RegExp; shape: NodeShape }> = [
    { regex: /^([A-Za-z0-9_.-]+)\(\((.+)\)\)$/, shape: "circle" },
    { regex: /^([A-Za-z0-9_.-]+)\(\[(.+)\]\)$/, shape: "stadium" },
    { regex: /^([A-Za-z0-9_.-]+)\[\((.+)\)\]$/, shape: "db" },
    { regex: /^([A-Za-z0-9_.-]+)\{(.+)\}$/, shape: "diamond" },
    { regex: /^([A-Za-z0-9_.-]+)\((.+)\)$/, shape: "round" },
    { regex: /^([A-Za-z0-9_.-]+)\[(.+)\]$/, shape: "rect" },
  ];

  for (const { regex, shape } of patterns) {
    const m = regex.exec(trimmed);
    if (m) {
      const label = (m[2] ?? "").replace(/^["']|["']$/g, "").trim();
      return { id: m[1]!, label: label || m[1]!, shape };
    }
  }

  const plain = /^([A-Za-z0-9_.-]+)$/.exec(trimmed);
  if (plain) {
    return { id: plain[1]! };
  }
  return null;
}

function renderFlowchart(
  lines: string[],
  dir: FlowDir,
  pal: Palette,
  markerId: string
): MermaidRenderResult {
  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];

  const ensureNode = (tokenRaw: string): string | null => {
    const parsed = parseNodeToken(tokenRaw);
    if (!parsed) return null;
    const existing = nodes.get(parsed.id);
    if (existing) {
      if (parsed.label) {
        existing.label = parsed.label;
        existing.shape = parsed.shape ?? existing.shape;
      }
      return existing.id;
    }
    const label = parsed.label ?? parsed.id;
    const shape = parsed.shape ?? "rect";
    const textW = estimateTextWidth(label);
    const width =
      shape === "circle"
        ? Math.max(54, Math.min(130, textW + 26))
        : Math.max(88, Math.min(240, textW + 36));
    const height =
      shape === "diamond" ? 56 : shape === "circle" ? width : 42;
    nodes.set(parsed.id, {
      id: parsed.id,
      label,
      shape,
      width,
      height,
      layer: 0,
      order: 0,
      x: 0,
      y: 0,
    });
    return parsed.id;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/;+$/, "").trim();
    if (!line || line.startsWith("%%")) continue;
    if (/^(subgraph|end|style|classDef|class|linkStyle|direction)\b/i.test(line)) {
      continue;
    }

    // Parse chained or single edge connectors outside brackets/quotes:
    // e.g. `A --> B --> C`, `A[Start] -->|ok| B[Mid] -.->|next| C[End]`, `A -- yes --> B`
    const segments: string[] = [];
    const connectors: Array<{ arrow: string; label?: string }> = [];
    let bracketDepth = 0;
    let quoteChar: string | null = null;
    let segStart = 0;
    let idx = 0;

    while (idx < line.length) {
      const ch = line[idx] ?? "";
      if (quoteChar) {
        if (ch === quoteChar && line[idx - 1] !== "\\") {
          quoteChar = null;
        }
        idx += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quoteChar = ch;
        idx += 1;
        continue;
      }
      if (ch === "[" || ch === "(" || ch === "{") {
        bracketDepth += 1;
        idx += 1;
        continue;
      }
      if (ch === "]" || ch === ")" || ch === "}") {
        bracketDepth = Math.max(0, bracketDepth - 1);
        idx += 1;
        continue;
      }

      if (bracketDepth === 0) {
        const restLine = line.slice(idx);
        const mLabeled =
          /^--\s+([^->]+?)\s+(-->|-.->|==>)\s*/.exec(restLine);
        if (mLabeled && idx > segStart) {
          segments.push(line.slice(segStart, idx).trim());
          connectors.push({
            arrow: mLabeled[2] ?? "-->",
            label: (mLabeled[1] ?? "").trim(),
          });
          idx += mLabeled[0].length;
          segStart = idx;
          continue;
        }

        const mPipe =
          /^(<-->|-->|-.->|==>|---)\s*(?:\|([^|]+)\|)?\s*/.exec(restLine);
        if (mPipe && idx > segStart) {
          segments.push(line.slice(segStart, idx).trim());
          connectors.push({
            arrow: mPipe[1] ?? "-->",
            label: mPipe[2]?.trim(),
          });
          idx += mPipe[0].length;
          segStart = idx;
          continue;
        }
      }

      idx += 1;
    }

    if (connectors.length > 0) {
      segments.push(line.slice(segStart).trim());
      for (let k = 0; k < connectors.length; k += 1) {
        const leftPart = segments[k] ?? "";
        const rightPart = segments[k + 1] ?? "";
        const conn = connectors[k]!;
        if (!leftPart || !rightPart) continue;
        // Support multi-source/target `&`: A & B --> C
        const leftItems = leftPart.split("&").map((s) => s.trim());
        const rightItems = rightPart.split("&").map((s) => s.trim());
        for (const lItem of leftItems) {
          const fromId = ensureNode(lItem);
          if (!fromId) continue;
          for (const rItem of rightItems) {
            const toId = ensureNode(rItem);
            if (!toId) continue;
            edges.push({
              from: fromId,
              to: toId,
              label: conn.label,
              style:
                conn.arrow === "-.->"
                  ? "dotted"
                  : conn.arrow === "==>"
                  ? "thick"
                  : "solid",
              bidirectional: conn.arrow === "<-->",
            });
          }
        }
      }
    } else {
      ensureNode(line);
    }
  }

  if (nodes.size === 0) {
    return {
      ok: false,
      svg: "",
      error: "Flowchart 未包含可识别的节点或连线（例如 A[开始] --> B[结束]）",
    };
  }

  // Assign layers via cycle-safe longest-path BFS
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of nodes.keys()) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const e of edges) {
    adj.get(e.from)?.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  if (queue.length === 0) {
    const first = nodes.keys().next().value;
    if (first) queue.push(first);
  }

  const visitCounts = new Map<string, number>();
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curNode = nodes.get(cur);
    if (!curNode) continue;
    for (const nextId of adj.get(cur) ?? []) {
      const nextNode = nodes.get(nextId);
      if (!nextNode) continue;
      const count = visitCounts.get(nextId) ?? 0;
      if (count > nodes.size) continue; // Cycle guard
      if (nextNode.layer <= curNode.layer) {
        nextNode.layer = curNode.layer + 1;
        visitCounts.set(nextId, count + 1);
        queue.push(nextId);
      }
    }
  }

  const layers = new Map<number, FlowNode[]>();
  for (const node of nodes.values()) {
    const list = layers.get(node.layer) ?? [];
    node.order = list.length;
    list.push(node);
    layers.set(node.layer, list);
  }

  const isHorizontal = dir === "LR" || dir === "RL";
  const isReversed = dir === "RL" || dir === "BT";
  const sortedLayerKeys = Array.from(layers.keys()).sort((a, b) =>
    isReversed ? b - a : a - b
  );

  const pad = 28;
  const layerGap = isHorizontal ? 76 : 64;
  const itemGap = 28;

  let cursorPrimary = pad;
  let maxCross = 0;

  for (const lKey of sortedLayerKeys) {
    const group = layers.get(lKey) ?? [];
    const primarySize = Math.max(
      ...group.map((n) => (isHorizontal ? n.width : n.height))
    );
    const totalCross =
      group.reduce((acc, n) => acc + (isHorizontal ? n.height : n.width), 0) +
      Math.max(0, group.length - 1) * itemGap;
    maxCross = Math.max(maxCross, totalCross);
    cursorPrimary += primarySize + layerGap;
  }

  const contentCrossSpan = Math.max(160, maxCross);
  cursorPrimary = pad;

  for (const lKey of sortedLayerKeys) {
    const group = layers.get(lKey) ?? [];
    const primarySize = Math.max(
      ...group.map((n) => (isHorizontal ? n.width : n.height))
    );
    const totalCross =
      group.reduce((acc, n) => acc + (isHorizontal ? n.height : n.width), 0) +
      Math.max(0, group.length - 1) * itemGap;
    let cursorCross = pad + (contentCrossSpan - totalCross) / 2;

    for (const node of group) {
      if (isHorizontal) {
        node.x = cursorPrimary + primarySize / 2;
        node.y = cursorCross + node.height / 2;
        cursorCross += node.height + itemGap;
      } else {
        node.x = cursorCross + node.width / 2;
        node.y = cursorPrimary + primarySize / 2;
        cursorCross += node.width + itemGap;
      }
    }
    cursorPrimary += primarySize + layerGap;
  }

  const svgWidth = Math.ceil(
    isHorizontal ? cursorPrimary - layerGap + pad : contentCrossSpan + pad * 2
  );
  const svgHeight = Math.ceil(
    isHorizontal ? contentCrossSpan + pad * 2 : cursorPrimary - layerGap + pad
  );

  const edgeSvg = edges
    .map((e) => {
      const a = nodes.get(e.from);
      const b = nodes.get(e.to);
      if (!a || !b) return "";
      let x1 = a.x;
      let y1 = a.y;
      let x2 = b.x;
      let y2 = b.y;
      if (isHorizontal) {
        x1 = a.x + (b.x >= a.x ? a.width / 2 : -a.width / 2);
        x2 = b.x + (b.x >= a.x ? -b.width / 2 : b.width / 2);
      } else {
        y1 = a.y + (b.y >= a.y ? a.height / 2 : -a.height / 2);
        y2 = b.y + (b.y >= a.y ? -b.height / 2 : b.height / 2);
      }
      const cx1 = isHorizontal ? (x1 + x2) / 2 : x1;
      const cy1 = isHorizontal ? y1 : (y1 + y2) / 2;
      const cx2 = isHorizontal ? (x1 + x2) / 2 : x2;
      const cy2 = isHorizontal ? y2 : (y1 + y2) / 2;

      const dash = e.style === "dotted" ? ' stroke-dasharray="5 4"' : "";
      const strokeW = e.style === "thick" ? "2.5" : "1.6";
      const markerEnd = ` marker-end="url(#${markerId})"`;
      const markerStart = e.bidirectional
        ? ` marker-start="url(#${markerId})"`
        : "";
      const path = `<path d="M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}" fill="none" stroke="${pal.edgeStroke}" stroke-width="${strokeW}"${dash}${markerEnd}${markerStart} />`;

      if (!e.label) return path;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const lw = Math.max(30, estimateTextWidth(e.label) + 14);
      return `${path}<rect x="${mx - lw / 2}" y="${my - 10}" width="${lw}" height="20" rx="6" fill="${pal.labelBg}" stroke="${pal.subgraphStroke}" stroke-width="1"/><text x="${mx}" y="${my + 4}" text-anchor="middle" font-size="11" font-family="var(--font-sans)" fill="${pal.labelText}">${escapeXml(e.label)}</text>`;
    })
    .join("");

  const nodeSvg = Array.from(nodes.values())
    .map((n) => {
      const left = n.x - n.width / 2;
      const top = n.y - n.height / 2;
      let shapeEl = "";
      if (n.shape === "diamond") {
        shapeEl = `<polygon points="${n.x},${top} ${left + n.width},${n.y} ${n.x},${top + n.height} ${left},${n.y}" fill="${pal.accentFill}" stroke="${pal.accentStroke}" stroke-width="1.6" />`;
      } else if (n.shape === "circle") {
        const r = Math.min(n.width, n.height) / 2;
        shapeEl = `<circle cx="${n.x}" cy="${n.y}" r="${r}" fill="${pal.nodeFill}" stroke="${pal.nodeStroke}" stroke-width="1.6" />`;
      } else if (n.shape === "stadium") {
        shapeEl = `<rect x="${left}" y="${top}" width="${n.width}" height="${n.height}" rx="${n.height / 2}" fill="${pal.nodeFill}" stroke="${pal.nodeStroke}" stroke-width="1.6" />`;
      } else if (n.shape === "round") {
        shapeEl = `<rect x="${left}" y="${top}" width="${n.width}" height="${n.height}" rx="12" fill="${pal.nodeFill}" stroke="${pal.nodeStroke}" stroke-width="1.6" />`;
      } else if (n.shape === "db") {
        shapeEl = `<rect x="${left}" y="${top}" width="${n.width}" height="${n.height}" rx="8" fill="${pal.accentFill}" stroke="${pal.nodeStroke}" stroke-width="1.6" /><ellipse cx="${n.x}" cy="${top + 6}" rx="${n.width / 2 - 2}" ry="5" fill="${pal.nodeFill}" stroke="${pal.nodeStroke}" stroke-width="1.2" />`;
      } else {
        shapeEl = `<rect x="${left}" y="${top}" width="${n.width}" height="${n.height}" rx="8" fill="${pal.nodeFill}" stroke="${pal.nodeStroke}" stroke-width="1.6" />`;
      }

      return `<g>${shapeEl}<text x="${n.x}" y="${n.y + 4.5}" text-anchor="middle" font-size="13" font-weight="500" font-family="var(--font-sans)" fill="${pal.nodeText}">${escapeXml(n.label)}</text></g>`;
    })
    .join("");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="${svgWidth}" height="${svgHeight}" role="img" aria-label="Mermaid 流程图"><defs><marker id="${markerId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="${pal.edgeStroke}" /></marker></defs>${edgeSvg}${nodeSvg}</svg>`;

  return { ok: true, svg, diagramType: "flowchart" };
}

/* ============================================================================
   2. Sequence Diagram Renderer
   ============================================================================ */

function renderSequenceDiagram(
  lines: string[],
  pal: Palette,
  markerId: string
): MermaidRenderResult {
  const participants: Array<{ id: string; label: string }> = [];
  const pMap = new Map<string, number>();

  const ensureParticipant = (id: string, label?: string): number => {
    const cleanId = id.trim();
    if (pMap.has(cleanId)) {
      const idx = pMap.get(cleanId)!;
      if (label) participants[idx]!.label = label;
      return idx;
    }
    const idx = participants.length;
    participants.push({ id: cleanId, label: label ?? cleanId });
    pMap.set(cleanId, idx);
    return idx;
  };

  interface SeqStep {
    kind: "message" | "note";
    fromIdx: number;
    toIdx: number;
    text: string;
    dashed?: boolean;
  }
  const steps: SeqStep[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("%%")) continue;

    const pMatch = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i.exec(
      line
    );
    if (pMatch) {
      ensureParticipant(pMatch[1]!, pMatch[2]?.trim());
      continue;
    }

    const msgMatch =
      /^([A-Za-z0-9_.-]+)\s*(-->>|->>|-->|->)\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(
        line
      );
    if (msgMatch) {
      const fromIdx = ensureParticipant(msgMatch[1]!);
      const arrow = msgMatch[2] ?? "->>";
      const toIdx = ensureParticipant(msgMatch[3]!);
      steps.push({
        kind: "message",
        fromIdx,
        toIdx,
        text: (msgMatch[4] ?? "").trim(),
        dashed: arrow.startsWith("--"),
      });
      continue;
    }

    const noteMatch =
      /^Note\s+(?:over|left of|right of)\s+([A-Za-z0-9_.-]+)(?:\s*,\s*([A-Za-z0-9_.-]+))?\s*:\s*(.*)$/i.exec(
        line
      );
    if (noteMatch) {
      const idxA = ensureParticipant(noteMatch[1]!);
      const idxB = noteMatch[2] ? ensureParticipant(noteMatch[2]) : idxA;
      steps.push({
        kind: "note",
        fromIdx: idxA,
        toIdx: idxB,
        text: (noteMatch[3] ?? "").trim(),
      });
    }
  }

  if (participants.length === 0) {
    return {
      ok: false,
      svg: "",
      error: "sequenceDiagram 未包含可识别的参与者或消息（例如 Alice->>Bob: Hello）",
    };
  }

  const colGap = 156;
  const padX = 88;
  const boxW = 112;
  const boxH = 36;
  const topY = 24;
  const stepH = 48;
  const startStepY = topY + boxH + 34;
  const bottomBoxY = startStepY + Math.max(1, steps.length) * stepH + 14;
  const svgW = Math.max(280, (participants.length - 1) * colGap + padX * 2);
  const svgH = bottomBoxY + boxH + 24;

  const colX = (idx: number) => padX + idx * colGap;

  const lifelines = participants
    .map((p, idx) => {
      const x = colX(idx);
      return `<line x1="${x}" y1="${topY + boxH}" x2="${x}" y2="${bottomBoxY}" stroke="${pal.subgraphStroke}" stroke-width="1.5" stroke-dasharray="5 4" />
      <rect x="${x - boxW / 2}" y="${topY}" width="${boxW}" height="${boxH}" rx="9" fill="${pal.nodeFill}" stroke="${pal.nodeStroke}" stroke-width="1.5" />
      <text x="${x}" y="${topY + 22}" text-anchor="middle" font-size="12.5" font-weight="600" font-family="var(--font-sans)" fill="${pal.nodeText}">${escapeXml(p.label)}</text>
      <rect x="${x - boxW / 2}" y="${bottomBoxY}" width="${boxW}" height="${boxH}" rx="9" fill="${pal.nodeFill}" stroke="${pal.nodeStroke}" stroke-width="1.5" />
      <text x="${x}" y="${bottomBoxY + 22}" text-anchor="middle" font-size="12.5" font-weight="600" font-family="var(--font-sans)" fill="${pal.nodeText}">${escapeXml(p.label)}</text>`;
    })
    .join("");

  const stepsSvg = steps
    .map((step, i) => {
      const y = startStepY + i * stepH;
      const x1 = colX(step.fromIdx);
      const x2 = colX(step.toIdx);
      if (step.kind === "note") {
        const cx = (x1 + x2) / 2;
        const w = Math.max(100, estimateTextWidth(step.text) + 22);
        return `<rect x="${cx - w / 2}" y="${y - 16}" width="${w}" height="28" rx="7" fill="${pal.accentFill}" stroke="${pal.accentStroke}" stroke-width="1.2" /><text x="${cx}" y="${y + 2}" text-anchor="middle" font-size="11.5" font-family="var(--font-sans)" fill="${pal.nodeText}">${escapeXml(step.text)}</text>`;
      }
      if (step.fromIdx === step.toIdx) {
        return `<path d="M ${x1} ${y - 8} C ${x1 + 48} ${y - 8}, ${x1 + 48} ${y + 16}, ${x1 + 2} ${y + 16}" fill="none" stroke="${pal.edgeStroke}" stroke-width="1.5" ${
          step.dashed ? 'stroke-dasharray="5 3"' : ""
        } marker-end="url(#${markerId})" /><text x="${x1 + 26}" y="${y - 12}" font-size="11.5" font-family="var(--font-sans)" fill="${pal.labelText}">${escapeXml(step.text)}</text>`;
      }
      const midX = (x1 + x2) / 2;
      return `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${pal.edgeStroke}" stroke-width="1.6" ${
        step.dashed ? 'stroke-dasharray="5 3"' : ""
      } marker-end="url(#${markerId})" /><text x="${midX}" y="${y - 8}" text-anchor="middle" font-size="12" font-family="var(--font-sans)" fill="${pal.nodeText}">${escapeXml(step.text)}</text>`;
    })
    .join("");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="Mermaid 时序图"><defs><marker id="${markerId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="${pal.edgeStroke}" /></marker></defs>${lifelines}${stepsSvg}</svg>`;

  return { ok: true, svg, diagramType: "sequenceDiagram" };
}

/* ============================================================================
   3. Mindmap Renderer
   ============================================================================ */

interface MindNode {
  label: string;
  indent: number;
  children: MindNode[];
  x: number;
  y: number;
  w: number;
  h: number;
}

function cleanMindmapLabel(raw: string): string {
  return raw
    .trim()
    .replace(/^\(\((.+)\)\)$/, "$1")
    .replace(/^\[(.+)\]$/, "$1")
    .replace(/^\((.+)\)$/, "$1")
    .replace(/^root\((.+)\)$/i, "$1")
    .trim();
}

function renderMindmap(lines: string[], pal: Palette): MermaidRenderResult {
  const flat: Array<{ indent: number; label: string }> = [];
  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith("%%")) continue;
    const indent = raw.search(/\S/);
    const label = cleanMindmapLabel(raw);
    if (label) flat.push({ indent, label });
  }

  if (flat.length === 0) {
    return {
      ok: false,
      svg: "",
      error: "mindmap 未包含任何节点内容",
    };
  }

  const root: MindNode = {
    label: flat[0]!.label,
    indent: flat[0]!.indent,
    children: [],
    x: 0,
    y: 0,
    w: Math.max(96, estimateTextWidth(flat[0]!.label) + 30),
    h: 38,
  };

  const stack: MindNode[] = [root];
  for (let i = 1; i < flat.length; i += 1) {
    const item = flat[i]!;
    const node: MindNode = {
      label: item.label,
      indent: item.indent,
      children: [],
      x: 0,
      y: 0,
      w: Math.max(84, estimateTextWidth(item.label) + 26),
      h: 34,
    };
    while (stack.length > 1 && stack[stack.length - 1]!.indent >= item.indent) {
      stack.pop();
    }
    stack[stack.length - 1]!.children.push(node);
    stack.push(node);
  }

  const branchColors = ["#0087FF", "#10B981", "#F59E0B", "#8B5CF6", "#F43F5E"];
  let leafY = 28;
  const rowGap = 16;
  const colStep = 172;
  let maxRight = 220;

  const layoutTree = (node: MindNode, depth: number): number => {
    node.x = 24 + depth * colStep;
    maxRight = Math.max(maxRight, node.x + node.w + 28);
    if (node.children.length === 0) {
      node.y = leafY;
      leafY += node.h + rowGap;
      return node.y;
    }
    const childYs = node.children.map((c) => layoutTree(c, depth + 1));
    node.y = (childYs[0]! + childYs[childYs.length - 1]!) / 2;
    return node.y;
  };

  layoutTree(root, 0);
  const svgH = Math.max(120, leafY + 12);
  const svgW = Math.ceil(maxRight);

  const elements: string[] = [];
  const drawNode = (node: MindNode, depth: number, branchIdx: number) => {
    const strokeColor =
      depth === 0
        ? pal.accentStroke
        : branchColors[branchIdx % branchColors.length] ?? pal.nodeStroke;
    const fillColor = depth === 0 ? pal.accentFill : pal.nodeFill;

    node.children.forEach((child, idx) => {
      const cIdx = depth === 0 ? idx : branchIdx;
      const cColor = branchColors[cIdx % branchColors.length] ?? pal.edgeStroke;
      const x1 = node.x + node.w;
      const y1 = node.y + node.h / 2;
      const x2 = child.x;
      const y2 = child.y + child.h / 2;
      const mx = (x1 + x2) / 2;
      elements.push(
        `<path d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" fill="none" stroke="${cColor}" stroke-width="1.8" stroke-opacity="0.72" />`
      );
      drawNode(child, depth + 1, cIdx);
    });

    elements.push(
      `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="${depth === 0 ? 12 : 9}" fill="${fillColor}" stroke="${strokeColor}" stroke-width="1.6" />` +
        `<text x="${node.x + node.w / 2}" y="${node.y + node.h / 2 + 4.5}" text-anchor="middle" font-size="${depth === 0 ? 13 : 12}" font-weight="${depth === 0 ? 600 : 500}" font-family="var(--font-sans)" fill="${pal.nodeText}">${escapeXml(node.label)}</text>`
    );
  };

  drawNode(root, 0, 0);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="Mermaid 思维导图">${elements.join("")}</svg>`;
  return { ok: true, svg, diagramType: "mindmap" };
}

/* ============================================================================
   4. Pie Chart Renderer
   ============================================================================ */

function renderPie(lines: string[], pal: Palette): MermaidRenderResult {
  let title = "";
  const slices: Array<{ label: string; value: number }> = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("%%")) continue;
    const tMatch = /^title\s+(.+)$/i.exec(line);
    if (tMatch) {
      title = tMatch[1]!.trim();
      continue;
    }
    const sMatch = /^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/.exec(line);
    if (sMatch) {
      const val = Number(sMatch[2]);
      if (Number.isFinite(val) && val > 0) {
        slices.push({ label: sMatch[1]!, value: val });
      }
    }
  }
  if (slices.length === 0) {
    return { ok: false, svg: "", error: 'pie 图表缺少数据项（例如 "核心功能" : 60）' };
  }
  const total = slices.reduce((acc, s) => acc + s.value, 0);
  const colors = ["#0087FF", "#10B981", "#F59E0B", "#8B5CF6", "#F43F5E", "#06B6D4"];
  const cx = 110;
  const cy = title ? 124 : 104;
  const r = 74;
  let angle = -Math.PI / 2;

  const paths = slices
    .map((s, i) => {
      const sweep = (s.value / total) * Math.PI * 2;
      const c = colors[i % colors.length]!;
      if (slices.length === 1 || sweep >= Math.PI * 2 - 1e-6) {
        return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c}" stroke="${pal.nodeFill}" stroke-width="2" />`;
      }
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      angle += sweep;
      const x2 = cx + r * Math.cos(angle);
      const y2 = cy + r * Math.sin(angle);
      const large = sweep > Math.PI ? 1 : 0;
      return `<path d="M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z" fill="${c}" stroke="${pal.nodeFill}" stroke-width="2" />`;
    })
    .join("");

  const legend = slices
    .map((s, i) => {
      const y = (title ? 58 : 38) + i * 24;
      const c = colors[i % colors.length]!;
      const pct = Math.round((s.value / total) * 100);
      return `<rect x="214" y="${y}" width="12" height="12" rx="3" fill="${c}" /><text x="234" y="${y + 10.5}" font-size="12" font-family="var(--font-sans)" fill="${pal.nodeText}">${escapeXml(s.label)} (${pct}%)</text>`;
    })
    .join("");

  const titleSvg = title
    ? `<text x="190" y="24" text-anchor="middle" font-size="13.5" font-weight="600" font-family="var(--font-sans)" fill="${pal.nodeText}">${escapeXml(title)}</text>`
    : "";

  const svgH = Math.max(210, (title ? 70 : 50) + slices.length * 24);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 ${svgH}" width="380" height="${svgH}" role="img" aria-label="Mermaid 饼图">${titleSvg}${paths}${legend}</svg>`;
  return { ok: true, svg, diagramType: "pie" };
}

export function renderMermaidToSvg(
  code: string,
  theme: "light" | "dark" = "light"
): MermaidRenderResult {
  const lines = code
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((l) => l.trim().length > 0);

  if (lines.length === 0) {
    return { ok: false, svg: "", error: "请输入 Mermaid 图表定义" };
  }

  const header = lines[0]!.trim();
  const rest = lines.slice(1);
  const pal = getPalette(theme);
  const suffix = hashMarkerSuffix(`${code}::${theme}`);

  const flowMatch = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i.exec(header);
  if (flowMatch || /^(?:flowchart|graph)\b/i.test(header)) {
    const dir = (flowMatch?.[1]?.toUpperCase() ?? "TD") as FlowDir;
    return renderFlowchart(rest, dir, pal, `craft-mermaid-arrow-${suffix}`);
  }

  if (/^sequenceDiagram\b/i.test(header)) {
    return renderSequenceDiagram(rest, pal, `craft-seq-arrow-${suffix}`);
  }

  if (/^mindmap\b/i.test(header)) {
    return renderMindmap(rest, pal);
  }

  if (/^pie\b/i.test(header)) {
    return renderPie(rest, pal);
  }

  return {
    ok: false,
    svg: "",
    error: `暂不支持或无法识别的图表类型 "${header}"。支持：flowchart TD/LR、sequenceDiagram、mindmap、pie`,
  };
}
