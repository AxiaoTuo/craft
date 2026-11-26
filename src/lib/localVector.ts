import type {
  BlockType,
  DocumentPage,
  FolderNode,
  KnowledgeSpace,
  SearchMatchSource,
  SearchMode,
  SemanticSearchHitItem,
  SemanticSearchResult,
  VectorIndexStatusDto,
} from "@/types/block";

export const VECTOR_DIM = 256;
export const VECTOR_MODEL = "xt-local-hash-v1";
export const RRF_K = 60;
export const DEFAULT_SEMANTIC_MIN_SIMILARITY = 0.12;

const TITLE_BOOST = 1.8;
const BODY_WEIGHT = 1.0;

function isCjkCodePoint(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af)
  );
}

function isAsciiWordCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) // a-z
  );
}

/**
 * Deterministic 32-bit FNV-1a hash over UTF-16 code units.
 */
function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function addWeightedFeature(
  vec: Float32Array,
  feature: string,
  weight: number
): void {
  const h1 = fnv1a32(feature, 0x811c9dc5);
  const h2 = fnv1a32(feature, 0x9e3779b1);
  const bucket = h1 & (VECTOR_DIM - 1);
  const sign = (h2 & 1) === 0 ? 1 : -1;
  vec[bucket] = (vec[bucket] ?? 0) + sign * weight;
}

function accumulateTextFeatures(
  vec: Float32Array,
  text: string,
  fieldWeight: number
): void {
  if (!text || fieldWeight <= 0) {
    return;
  }

  let cjkRun: string[] = [];
  let asciiBuf = "";

  const flushCjkRun = () => {
    if (cjkRun.length === 0) return;
    for (let i = 0; i < cjkRun.length; i += 1) {
      const ch = cjkRun[i];
      if (ch) {
        addWeightedFeature(vec, `cu:${ch}`, fieldWeight * 0.9);
      }
      if (i + 1 < cjkRun.length) {
        const next = cjkRun[i + 1];
        if (ch && next) {
          addWeightedFeature(vec, `cb:${ch}${next}`, fieldWeight * 1.45);
        }
      }
    }
    cjkRun = [];
  };

  const flushAsciiBuf = () => {
    if (asciiBuf.length === 0) return;
    const word = asciiBuf.toLowerCase();
    asciiBuf = "";

    if (word.length >= 2) {
      addWeightedFeature(vec, `aw:${word}`, fieldWeight * 1.5);
    } else {
      addWeightedFeature(vec, `aw:${word}`, fieldWeight * 0.6);
    }

    if (word.length >= 3) {
      const padded = `^${word}$`;
      for (let i = 0; i <= padded.length - 3; i += 1) {
        addWeightedFeature(
          vec,
          `ag:${padded.slice(i, i + 3)}`,
          fieldWeight * 0.65
        );
      }
    }
  };

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (isCjkCodePoint(code)) {
      flushAsciiBuf();
      cjkRun.push(text[i] ?? "");
    } else if (isAsciiWordCode(code)) {
      flushCjkRun();
      asciiBuf += text[i] ?? "";
    } else {
      flushCjkRun();
      flushAsciiBuf();
    }
  }

  flushCjkRun();
  flushAsciiBuf();
}

/**
 * Pure TypeScript 256-dim deterministic multilingual local semantic embedder
 * mirroring Rust `src-tauri/src/vector.rs`:
 * - CJK unigrams & overlapping bigrams
 * - Lowercased ASCII words & character 3-grams
 * - Title boosted 1.8x vs body 1.0x
 * - Signed feature hashing into 256 buckets, L2 normalized
 */
export function embedText(title: string, body = ""): Float32Array {
  const vec = new Float32Array(VECTOR_DIM);
  accumulateTextFeatures(vec, title, TITLE_BOOST);
  accumulateTextFeatures(vec, body, BODY_WEIGHT);

  let sumSq = 0;
  for (let i = 0; i < VECTOR_DIM; i += 1) {
    const val = vec[i] ?? 0;
    sumSq += val * val;
  }

  if (sumSq <= 0) {
    return vec;
  }

  const invNorm = 1 / Math.sqrt(sumSq);
  for (let i = 0; i < VECTOR_DIM; i += 1) {
    vec[i] = (vec[i] ?? 0) * invNorm;
  }
  return vec;
}

/**
 * Computes cosine similarity between two equal-length vectors.
 */
export function cosineSimilarity(
  a: ArrayLike<number>,
  b: ArrayLike<number>
): number {
  if (a.length !== b.length || a.length === 0) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }

  if (normA <= 0 || normB <= 0) {
    return 0;
  }

  const raw = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Math.max(-1, Math.min(1, raw));
}

export interface SemanticRankedEntry {
  id: string;
  similarity: number;
}

export interface RrfFusedEntry {
  id: string;
  rrfScore: number;
  normalizedScore: number;
  matchSource: SearchMatchSource;
  ftsRank: number | null;
  semanticRank: number | null;
  similarity: number;
}

/**
 * Reciprocal Rank Fusion (RRF) combining FTS5 ranked hits and dense vector similarity hits.
 */
export function fuseReciprocalRank(
  ftsRankedIds: string[],
  semanticRanked: SemanticRankedEntry[],
  k = RRF_K
): RrfFusedEntry[] {
  const entries = new Map<
    string,
    {
      ftsRank: number | null;
      semanticRank: number | null;
      similarity: number;
      rrfScore: number;
    }
  >();

  ftsRankedIds.forEach((id, idx) => {
    const rank = idx + 1;
    const prev = entries.get(id);
    if (prev) {
      prev.ftsRank = rank;
      prev.rrfScore += 1 / (k + rank);
    } else {
      entries.set(id, {
        ftsRank: rank,
        semanticRank: null,
        similarity: 0,
        rrfScore: 1 / (k + rank),
      });
    }
  });

  semanticRanked.forEach((item, idx) => {
    const rank = idx + 1;
    const prev = entries.get(item.id);
    if (prev) {
      prev.semanticRank = rank;
      prev.similarity = item.similarity;
      prev.rrfScore += 1 / (k + rank);
    } else {
      entries.set(item.id, {
        ftsRank: null,
        semanticRank: rank,
        similarity: item.similarity,
        rrfScore: 1 / (k + rank),
      });
    }
  });

  const maxTheoreticalRrf = 2 / (k + 1);
  const fused: RrfFusedEntry[] = [];

  for (const [id, data] of entries.entries()) {
    const matchSource: SearchMatchSource =
      data.ftsRank !== null && data.semanticRank !== null
        ? "hybrid"
        : data.semanticRank !== null
          ? "semantic"
          : "fts";

    const rrfNorm = Math.min(1, data.rrfScore / maxTheoreticalRrf);
    const normalizedScore =
      matchSource === "hybrid"
        ? Math.min(0.99, Math.max(rrfNorm, 0.55 * rrfNorm + 0.45 * data.similarity))
        : matchSource === "semantic"
          ? Math.max(0, Math.min(0.99, data.similarity))
          : Math.max(0.15, Math.min(0.98, rrfNorm * 1.45));

    fused.push({
      id,
      rrfScore: data.rrfScore,
      normalizedScore,
      matchSource,
      ftsRank: data.ftsRank,
      semanticRank: data.semanticRank,
      similarity: data.similarity,
    });
  }

  fused.sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
    if (b.similarity !== a.similarity) return b.similarity - a.similarity;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return fused;
}

interface SearchCandidate {
  id: string;
  blockId: string;
  pageId: string;
  blockType: BlockType;
  spaceId: string;
  pageTitle: string;
  pageIcon: string;
  breadcrumb: string[];
  title: string;
  snippet: string;
  embedTitle: string;
  embedBody: string;
  updatedAt: number;
}

function buildSearchCandidates(
  documents: DocumentPage[],
  spaces: KnowledgeSpace[],
  folders: FolderNode[],
  scopeSpaceId: string | null
): {
  candidates: SearchCandidate[];
  totalIndexed: number;
  indexedVectors: number;
} {
  const docById = new Map(documents.map((d) => [d.id, d]));
  const spaceById = new Map(spaces.map((s) => [s.id, s.name]));
  const folderById = new Map(folders.map((f) => [f.id, f.name]));

  const buildBreadcrumb = (doc: DocumentPage, includeSelf: boolean): string[] => {
    const chain: DocumentPage[] = [];
    const seen = new Set<string>();
    let cur: DocumentPage | undefined = doc;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.push(cur);
      cur = cur.parentId ? docById.get(cur.parentId) : undefined;
    }
    chain.reverse();

    const crumbs: string[] = [];
    const spName = spaceById.get(doc.spaceId);
    if (spName) crumbs.push(spName);
    const rootFolderId = chain[0]?.folderId ?? doc.folderId;
    if (rootFolderId) {
      const fName = folderById.get(rootFolderId);
      if (fName) crumbs.push(fName);
    }
    const targetChain = includeSelf ? chain : chain.slice(0, -1);
    for (const item of targetChain) {
      crumbs.push(item.title);
    }
    return crumbs;
  };

  const activeDocs = documents.filter(
    (d) => !d.trashed && (!scopeSpaceId || d.spaceId === scopeSpaceId)
  );

  let totalIndexed = 0;
  let indexedVectors = 0;
  const candidates: SearchCandidate[] = [];

  for (const doc of activeDocs) {
    const nonCardBlocks = doc.blocks.filter((b) => b.type !== "card");
    totalIndexed += 1 + nonCardBlocks.length;

    const docSnippet = doc.subtitle.trim();
    const docHasContent = `${doc.title} ${docSnippet}`.trim().length > 0;
    if (docHasContent) {
      indexedVectors += 1;
    }

    candidates.push({
      id: doc.id,
      blockId: doc.id,
      pageId: doc.id,
      blockType: doc.isCardSubpage ? "card" : "page",
      spaceId: doc.spaceId,
      pageTitle: doc.title,
      pageIcon: doc.icon,
      breadcrumb: buildBreadcrumb(doc, false),
      title: doc.title,
      snippet: docSnippet,
      embedTitle: doc.title,
      embedBody: docSnippet,
      updatedAt: doc.updatedAtMs ?? Date.now(),
    });

    for (const blk of nonCardBlocks) {
      if (blk.type === "divider") {
        continue;
      }
      const bodyText =
        `${blk.content.text} ${blk.content.secondaryText ?? ""} ${blk.content.imageCaption ?? ""}`.trim();
      if (!bodyText) {
        continue;
      }
      indexedVectors += 1;
      candidates.push({
        id: blk.id,
        blockId: blk.id,
        pageId: doc.id,
        blockType: blk.type,
        spaceId: doc.spaceId,
        pageTitle: doc.title,
        pageIcon: doc.icon,
        breadcrumb: buildBreadcrumb(doc, true),
        title: doc.title,
        snippet: bodyText.slice(0, 140),
        embedTitle: doc.title,
        embedBody: bodyText,
        updatedAt: blk.updatedAt ?? doc.updatedAtMs ?? Date.now(),
      });
    }
  }

  return { candidates, totalIndexed, indexedVectors };
}

export interface LocalHybridSearchOptions {
  query: string;
  spaceId?: string | null;
  mode?: SearchMode;
  limit?: number;
  minSimilarity?: number;
  documents: DocumentPage[];
  spaces: KnowledgeSpace[];
  folders: FolderNode[];
}

/**
 * Full browser-mode Hybrid/Semantic/FTS search engine mirroring Rust SQLite FTS5 + 256d Vector RRF.
 */
export function runLocalHybridSearch(
  options: LocalHybridSearchOptions
): SemanticSearchResult {
  const t0 =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  const mode: SearchMode = options.mode ?? "hybrid";
  const limit = options.limit ?? 24;
  const minSimilarity = options.minSimilarity ?? DEFAULT_SEMANTIC_MIN_SIMILARITY;
  const q = options.query.trim();

  const { candidates, totalIndexed, indexedVectors } = buildSearchCandidates(
    options.documents,
    options.spaces,
    options.folders,
    options.spaceId ?? null
  );

  // Empty query -> recent pages & cards
  if (q.length === 0) {
    const recentContainers = candidates
      .filter((c) => c.blockType === "page" || c.blockType === "card")
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map<SemanticSearchHitItem>((c) => ({
        blockId: c.blockId,
        pageId: c.pageId,
        blockType: c.blockType,
        spaceId: c.spaceId,
        pageTitle: c.pageTitle,
        pageIcon: c.pageIcon,
        breadcrumb: c.breadcrumb,
        title: c.title,
        snippet: c.snippet,
        updatedAt: c.updatedAt,
        score: 1,
        matchSource: mode,
      }));

    const elapsedMs = Math.max(
      0.08,
      (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0
    );

    return {
      hits: recentContainers,
      elapsedMs,
      totalIndexed,
      indexedVectors,
      mode,
    };
  }

  const tokens = q
    .toLowerCase()
    .split(/\s+/)
    .filter((tk) => tk.length > 0);
  const candidateById = new Map(candidates.map((c) => [c.id, c]));

  // 1. FTS-style lexical match & ranking
  const ftsScored: Array<{ id: string; lexicalScore: number }> = [];
  if (mode === "fts" || mode === "hybrid") {
    for (const c of candidates) {
      const titleLower = c.embedTitle.toLowerCase();
      const bodyLower = c.embedBody.toLowerCase();
      const combined = `${titleLower} ${bodyLower}`;
      if (!tokens.every((tk) => combined.includes(tk))) {
        continue;
      }

      let lexScore = 0;
      for (const tk of tokens) {
        if (titleLower.includes(tk)) lexScore += 2.2;
        if (bodyLower.includes(tk)) lexScore += 1.0;
      }
      if (c.blockType === "page" || c.blockType === "card") {
        lexScore += 0.35;
      }
      ftsScored.push({ id: c.id, lexicalScore: lexScore });
    }
    ftsScored.sort((a, b) => b.lexicalScore - a.lexicalScore);
  }

  // 2. Local 256d Vector cosine similarity scan
  const semanticScored: SemanticRankedEntry[] = [];
  if (mode === "semantic" || mode === "hybrid") {
    const queryVec = embedText(q, q);
    for (const c of candidates) {
      const docVec = embedText(c.embedTitle, c.embedBody);
      const sim = cosineSimilarity(queryVec, docVec);
      if (sim >= minSimilarity) {
        semanticScored.push({ id: c.id, similarity: sim });
      }
    }
    semanticScored.sort((a, b) => b.similarity - a.similarity);
  }

  let hits: SemanticSearchHitItem[] = [];

  if (mode === "fts") {
    const maxLex = ftsScored[0]?.lexicalScore ?? 1;
    hits = ftsScored.slice(0, limit).flatMap((entry) => {
      const c = candidateById.get(entry.id);
      if (!c) return [];
      return [
        {
          blockId: c.blockId,
          pageId: c.pageId,
          blockType: c.blockType,
          spaceId: c.spaceId,
          pageTitle: c.pageTitle,
          pageIcon: c.pageIcon,
          breadcrumb: c.breadcrumb,
          title: c.title,
          snippet: c.snippet,
          updatedAt: c.updatedAt,
          score: Math.max(0.25, Math.min(1, entry.lexicalScore / maxLex)),
          matchSource: "fts" as const,
        },
      ];
    });
  } else if (mode === "semantic") {
    hits = semanticScored.slice(0, limit).flatMap((entry) => {
      const c = candidateById.get(entry.id);
      if (!c) return [];
      return [
        {
          blockId: c.blockId,
          pageId: c.pageId,
          blockType: c.blockType,
          spaceId: c.spaceId,
          pageTitle: c.pageTitle,
          pageIcon: c.pageIcon,
          breadcrumb: c.breadcrumb,
          title: c.title,
          snippet: c.snippet,
          updatedAt: c.updatedAt,
          score: Math.max(0, Math.min(1, entry.similarity)),
          matchSource: "semantic" as const,
        },
      ];
    });
  } else {
    const fused = fuseReciprocalRank(
      ftsScored.map((f) => f.id),
      semanticScored,
      RRF_K
    );
    hits = fused.slice(0, limit).flatMap((entry) => {
      const c = candidateById.get(entry.id);
      if (!c) return [];
      return [
        {
          blockId: c.blockId,
          pageId: c.pageId,
          blockType: c.blockType,
          spaceId: c.spaceId,
          pageTitle: c.pageTitle,
          pageIcon: c.pageIcon,
          breadcrumb: c.breadcrumb,
          title: c.title,
          snippet: c.snippet,
          updatedAt: c.updatedAt,
          score: entry.normalizedScore,
          matchSource: entry.matchSource,
        },
      ];
    });
  }

  const elapsedMs = Math.max(
    0.08,
    (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0
  );

  return {
    hits,
    elapsedMs,
    totalIndexed,
    indexedVectors,
    mode,
  };
}

/**
 * Computes browser-mode fallback vector index metrics from active `DocumentPage[]`.
 */
export function computeVectorIndexStatusFromDocuments(
  documents: DocumentPage[],
  computeEmbeddings = false
): VectorIndexStatusDto {
  let totalActiveBlocks = 0;
  let indexedVectors = 0;

  for (const doc of documents) {
    if (doc.trashed) continue;
    totalActiveBlocks += 1;
    const docText = `${doc.title} ${doc.subtitle}`.trim();
    if (docText.length > 0) {
      if (computeEmbeddings) {
        embedText(doc.title, doc.subtitle);
      }
      indexedVectors += 1;
    }

    for (const blk of doc.blocks) {
      if (blk.type === "card") continue;
      totalActiveBlocks += 1;
      if (blk.type === "divider") continue;
      const bodyText =
        `${blk.content.text} ${blk.content.secondaryText ?? ""} ${blk.content.imageCaption ?? ""}`.trim();
      if (bodyText.length > 0) {
        if (computeEmbeddings) {
          embedText(doc.title, bodyText);
        }
        indexedVectors += 1;
      }
    }
  }

  const coveragePercent =
    totalActiveBlocks > 0
      ? Math.round((indexedVectors / totalActiveBlocks) * 1000) / 10
      : 100;

  return {
    totalActiveBlocks,
    indexedVectors,
    dimensions: VECTOR_DIM,
    modelName: VECTOR_MODEL,
    coveragePercent,
  };
}
