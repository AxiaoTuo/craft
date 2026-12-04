import { mergeAttributes, Node } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownAZ,
  ArrowUpAZ,
  Columns,
  Plus,
  Rows,
  Sparkles,
  Table2,
  Trash2,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import {
  cloneTableData,
  columnIndexToLabel,
  createDefaultTableData,
  evaluateTableFormulas,
  formatTableCellValue,
  normalizeTableData,
  sortTableByColumn,
} from "@/lib/formula";
import { useAppStore } from "@/store/useAppStore";
import type {
  BlockAlignment,
  TableBlockData,
  TableCellData,
} from "@/types/block";

const CELL_FILL_SWATCHES: Array<{ id: string; label: string; value: string }> = [
  { id: "none", label: "透明", value: "" },
  { id: "gray", label: "浅灰", value: "rgba(100, 116, 139, 0.14)" },
  { id: "blue", label: "浅蓝", value: "rgba(0, 135, 255, 0.14)" },
  { id: "emerald", label: "浅绿", value: "rgba(16, 185, 129, 0.15)" },
  { id: "amber", label: "浅黄", value: "rgba(245, 158, 11, 0.17)" },
  { id: "rose", label: "浅红", value: "rgba(244, 63, 94, 0.14)" },
  { id: "violet", label: "浅紫", value: "rgba(139, 92, 246, 0.15)" },
];

const CELL_FORMATS: Array<{
  id: NonNullable<TableCellData["format"]>;
  label: string;
}> = [
  { id: "text", label: "文本" },
  { id: "number", label: "数字" },
  { id: "decimals", label: "两位小数" },
  { id: "percent", label: "百分比" },
  { id: "currency", label: "货币" },
];

function CraftTableView({
  node,
  updateAttributes,
  deleteNode,
  editor,
  selected,
  getPos,
}: ReactNodeViewProps) {
  const isEditable = editor.isEditable;
  const tableData = useMemo(
    () => normalizeTableData(node.attrs.tableData),
    [node.attrs.tableData]
  );

  const [activeCell, setActiveCell] = useState<{
    row: number;
    col: number;
  } | null>(null);
  const [editingCell, setEditingCell] = useState<{
    row: number;
    col: number;
  } | null>(null);
  const [draftValue, setDraftValue] = useState("");
  const [sortAscByCol, setSortAscByCol] = useState<Record<number, boolean>>({});
  const skipNextBlurCellRef = useRef<{ row: number; col: number } | null>(null);

  const colCount = tableData.rows[0]?.length ?? 1;

  const syncSelectedTableBlock = () => {
    const blkId =
      typeof node.attrs.blockId === "string" && node.attrs.blockId.length > 0
        ? node.attrs.blockId
        : null;
    const sel = editor.state.selection;
    if (
      !(sel instanceof NodeSelection && sel.node.attrs?.blockId === blkId) &&
      typeof getPos === "function"
    ) {
      const pos = getPos();
      if (typeof pos === "number") {
        try {
          editor.view.dispatch(
            editor.state.tr.setSelection(
              NodeSelection.create(editor.state.doc, pos)
            )
          );
        } catch {
          // Ignore fallback
        }
      }
    }
    if (blkId) {
      useAppStore.getState().selectBlock(blkId);
    }
  };

  const selectTableNodeInEditor = () => {
    syncSelectedTableBlock();
    if (typeof getPos !== "function") return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    const sel = editor.state.selection;
    if (sel instanceof NodeSelection && sel.from === pos) {
      return;
    }
    try {
      editor.view.dispatch(
        editor.state.tr.setSelection(
          NodeSelection.create(editor.state.doc, pos)
        )
      );
    } catch {
      editor.commands.setNodeSelection(pos);
    }
  };

  const commitTable = (mutator: (draft: TableBlockData) => void) => {
    if (!isEditable) return;
    const draft = cloneTableData(tableData);
    mutator(draft);
    const evaluated = evaluateTableFormulas(draft);
    updateAttributes({ tableData: evaluated });
  };

  const startEditCell = (r: number, c: number) => {
    syncSelectedTableBlock();
    setActiveCell({ row: r, col: c });
    if (!isEditable) return;
    const cell = tableData.rows[r]?.[c];
    setEditingCell({ row: r, col: c });
    setDraftValue(cell?.formula ? cell.formula : cell?.text ?? "");
  };

  const commitCellEdit = (r: number, c: number, raw: string) => {
    if (!isEditable) return;
    const existing = tableData.rows[r]?.[c];
    const currentRaw = existing?.formula ? existing.formula : existing?.text ?? "";
    if (raw === currentRaw) {
      setEditingCell(null);
      return;
    }
    const trimmed = raw.trim();
    commitTable((draft) => {
      const cell = draft.rows[r]?.[c];
      if (!cell) return;
      if (trimmed.startsWith("=")) {
        cell.formula = trimmed;
        cell.text = trimmed;
      } else {
        delete cell.formula;
        cell.text =
          cell.format && cell.format !== "text"
            ? formatTableCellValue(raw, cell.format)
            : raw;
      }
    });
    setEditingCell(null);
  };

  const handleAddRow = () => {
    commitTable((draft) => {
      draft.rows.push(
        Array.from({ length: colCount }, () => ({ text: "", align: "left" }))
      );
    });
  };

  const handleDeleteActiveRow = () => {
    if (tableData.rows.length <= 1) return;
    const targetRow = activeCell?.row ?? tableData.rows.length - 1;
    commitTable((draft) => {
      if (draft.rows.length <= 1) return;
      draft.rows.splice(targetRow, 1);
    });
    setActiveCell((prev) =>
      prev
        ? { row: Math.max(0, Math.min(prev.row, tableData.rows.length - 2)), col: prev.col }
        : null
    );
  };

  const handleAddColumn = () => {
    commitTable((draft) => {
      draft.rows.forEach((row, rIdx) => {
        row.push({
          text: rIdx === 0 && draft.hasHeaderRow ? `列 ${row.length + 1}` : "",
          align: "left",
        });
      });
    });
  };

  const handleDeleteActiveCol = () => {
    if (colCount <= 1) return;
    const targetCol = activeCell?.col ?? colCount - 1;
    commitTable((draft) => {
      if ((draft.rows[0]?.length ?? 0) <= 1) return;
      draft.rows.forEach((row) => {
        row.splice(targetCol, 1);
      });
    });
    setActiveCell((prev) =>
      prev
        ? { row: prev.row, col: Math.max(0, Math.min(prev.col, colCount - 2)) }
        : null
    );
  };

  const handleSortColumn = (colIdx: number) => {
    const asc = sortAscByCol[colIdx] !== false;
    setSortAscByCol((prev) => ({ ...prev, [colIdx]: !asc }));
    if (!isEditable) return;
    const sorted = sortTableByColumn(tableData, colIdx, asc);
    updateAttributes({ tableData: sorted });
  };

  const activeCellObj =
    activeCell && tableData.rows[activeCell.row]?.[activeCell.col]
      ? tableData.rows[activeCell.row]![activeCell.col]!
      : null;

  return (
    <NodeViewWrapper
      data-craft-table-block="true"
      data-type="table"
      className="craft-table-block relative z-10 my-4 select-none"
    >
      <div
        onPointerDown={(e) => {
          const target = e.target;
          if (
            target instanceof HTMLElement &&
            target.closest("input, textarea, select, button, td, th")
          ) {
            syncSelectedTableBlock();
            return;
          }
          selectTableNodeInEditor();
        }}
        className={`craft-table-interactive overflow-hidden rounded-[12px] border bg-[var(--bg-elevated)] shadow-2xs transition-shadow ${
          selected
            ? "border-[var(--craft-accent)] ring-2 ring-[var(--craft-accent)]/20"
            : "border-[var(--border-card)]"
        }`}
      >
        {/* Top Micro Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-black/[0.02] px-3 py-1.5 text-[11px] dark:bg-white/[0.03]">
          <div className="flex items-center gap-1.5">
            <Table2 aria-hidden="true" className="h-3.5 w-3.5 text-[var(--craft-accent)]" />
            <span className="font-medium text-[var(--text-secondary)]">
              表格 ({tableData.rows.length}×{colCount})
            </span>
            {activeCell && (
              <span className="rounded bg-[var(--craft-accent-soft)] px-1.5 py-0.5 font-craft-mono text-[10px] font-semibold text-[var(--craft-accent)]">
                {columnIndexToLabel(activeCell.col)}
                {activeCell.row + 1}
              </span>
            )}
          </div>

          {isEditable && (
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  commitTable((d) => {
                    d.hasHeaderRow = !d.hasHeaderRow;
                  })
                }
                className={`rounded-[6px] px-2 py-0.5 transition-colors ${
                  tableData.hasHeaderRow
                    ? "bg-[var(--craft-accent-soft)] font-medium text-[var(--craft-accent)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
                }`}
              >
                标题行
              </button>
              <button
                type="button"
                onClick={() =>
                  commitTable((d) => {
                    d.hasHeaderColumn = !d.hasHeaderColumn;
                  })
                }
                className={`rounded-[6px] px-2 py-0.5 transition-colors ${
                  tableData.hasHeaderColumn
                    ? "bg-[var(--craft-accent-soft)] font-medium text-[var(--craft-accent)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
                }`}
              >
                标题列
              </button>
              <button
                type="button"
                onClick={() =>
                  commitTable((d) => {
                    d.alternatingRows = !d.alternatingRows;
                  })
                }
                className={`rounded-[6px] px-2 py-0.5 transition-colors ${
                  tableData.alternatingRows
                    ? "bg-[var(--craft-accent-soft)] font-medium text-[var(--craft-accent)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
                }`}
              >
                斑马纹
              </button>

              <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--border-subtle)]" />

              <button
                type="button"
                title="添加行"
                onClick={handleAddRow}
                className="flex items-center gap-0.5 rounded-[6px] px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
              >
                <Plus aria-hidden="true" className="h-3 w-3" />
                <Rows aria-hidden="true" className="h-3 w-3" />
              </button>
              <button
                type="button"
                title="删除当前行"
                disabled={tableData.rows.length <= 1}
                onClick={handleDeleteActiveRow}
                className="rounded-[6px] px-1.5 py-0.5 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500 disabled:opacity-35"
              >
                -行
              </button>
              <button
                type="button"
                title="添加列"
                onClick={handleAddColumn}
                className="flex items-center gap-0.5 rounded-[6px] px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
              >
                <Plus aria-hidden="true" className="h-3 w-3" />
                <Columns aria-hidden="true" className="h-3 w-3" />
              </button>
              <button
                type="button"
                title="删除当前列"
                disabled={colCount <= 1}
                onClick={handleDeleteActiveCol}
                className="rounded-[6px] px-1.5 py-0.5 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500 disabled:opacity-35"
              >
                -列
              </button>
              <button
                type="button"
                aria-label="删除表格"
                title="删除表格"
                onClick={() => deleteNode()}
                className="rounded-[6px] p-1 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
              >
                <Trash2 aria-hidden="true" className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        {/* Active Cell Inspector Strip (Align, Fill, Format, Formula Hint) */}
        {isEditable && activeCell && activeCellObj && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1 text-[11px]">
            <div className="flex items-center gap-1">
              {(["left", "center", "right"] as BlockAlignment[]).map((al) => {
                const Icon =
                  al === "center"
                    ? AlignCenter
                    : al === "right"
                    ? AlignRight
                    : AlignLeft;
                return (
                  <button
                    key={al}
                    type="button"
                    aria-label={`单元格对齐 ${al}`}
                    onClick={() =>
                      commitTable((d) => {
                        const cell = d.rows[activeCell.row]?.[activeCell.col];
                        if (cell) cell.align = al;
                      })
                    }
                    className={`flex h-6 w-6 items-center justify-center rounded-[5px] ${
                      (activeCellObj.align ?? "left") === al
                        ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
                    }`}
                  >
                    <Icon aria-hidden="true" className="h-3 w-3" />
                  </button>
                );
              })}

              <span className="mx-1 h-3.5 w-[1px] bg-[var(--border-subtle)]" />

              {CELL_FILL_SWATCHES.map((sw) => (
                <button
                  key={sw.id}
                  type="button"
                  title={`背景色：${sw.label}`}
                  aria-label={`单元格背景色 ${sw.label}`}
                  onClick={() =>
                    commitTable((d) => {
                      const cell = d.rows[activeCell.row]?.[activeCell.col];
                      if (cell) {
                        if (sw.value) cell.fillColor = sw.value;
                        else delete cell.fillColor;
                      }
                    })
                  }
                  style={{
                    backgroundColor: sw.value || "transparent",
                  }}
                  className={`h-4 w-4 rounded-full border ${
                    (activeCellObj.fillColor ?? "") === sw.value
                      ? "border-[var(--craft-accent)] ring-1 ring-[var(--craft-accent)]"
                      : "border-black/15 dark:border-white/20"
                  }`}
                />
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <Sparkles aria-hidden="true" className="h-3 w-3 text-[var(--text-muted)]" />
              <span className="text-[10px] text-[var(--text-muted)]">
                支持 =SUM(ABOVE) / =AVERAGE(A2:B3)
              </span>
              <select
                aria-label="单元格格式"
                value={activeCellObj.format ?? "text"}
                onChange={(e) => {
                  const fmt = e.target.value as TableCellData["format"];
                  commitTable((d) => {
                    const cell = d.rows[activeCell.row]?.[activeCell.col];
                    if (cell) {
                      cell.format = fmt;
                      if (!cell.formula && fmt && fmt !== "text") {
                        cell.text = formatTableCellValue(cell.text, fmt);
                      }
                    }
                  });
                }}
                className="h-6 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
              >
                {CELL_FORMATS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* Data Grid */}
        <div className="craft-scroll overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            <tbody>
              {tableData.rows.map((row, rIdx) => {
                const isHeaderRow = tableData.hasHeaderRow && rIdx === 0;
                const isAltRow =
                  tableData.alternatingRows &&
                  !isHeaderRow &&
                  (tableData.hasHeaderRow ? rIdx % 2 === 0 : rIdx % 2 === 1);

                return (
                  <tr
                    key={`row-${rIdx}`}
                    className={
                      isHeaderRow
                        ? "bg-black/[0.035] font-semibold dark:bg-white/[0.055]"
                        : isAltRow
                        ? "bg-black/[0.015] dark:bg-white/[0.02]"
                        : ""
                    }
                  >
                    {row.map((cell, cIdx) => {
                      const isHeaderCol = tableData.hasHeaderColumn && cIdx === 0;
                      const isSelectedCell =
                        activeCell?.row === rIdx && activeCell?.col === cIdx;
                      const isEditing =
                        editingCell?.row === rIdx && editingCell?.col === cIdx;
                      const alignClass =
                        cell.align === "center"
                          ? "text-center"
                          : cell.align === "right"
                          ? "text-right"
                          : "text-left";
                      const CellTag = isHeaderRow || isHeaderCol ? "th" : "td";

                      return (
                        <CellTag
                          key={`cell-${rIdx}-${cIdx}`}
                          onClick={() => startEditCell(rIdx, cIdx)}
                          style={{
                            backgroundColor: cell.fillColor || undefined,
                          }}
                          className={`group/cell relative min-w-[96px] border-b border-r border-[var(--border-subtle)] px-2.5 py-1.5 align-middle last:border-r-0 ${alignClass} ${
                            isHeaderCol ? "font-semibold bg-black/[0.02] dark:bg-white/[0.03]" : ""
                          } ${
                            isSelectedCell
                              ? "ring-2 ring-inset ring-[var(--craft-accent)]"
                              : ""
                          }`}
                        >
                          {isEditing ? (
                            <input
                              key={`edit-${rIdx}-${cIdx}`}
                              autoFocus
                              type="text"
                              value={draftValue}
                              style={{ color: cell.textColor || undefined }}
                              onFocus={() => {
                                const skipped = skipNextBlurCellRef.current;
                                if (
                                  skipped &&
                                  skipped.row === rIdx &&
                                  skipped.col === cIdx
                                ) {
                                  skipNextBlurCellRef.current = null;
                                }
                              }}
                              onChange={(e) => setDraftValue(e.target.value)}
                              onBlur={() => {
                                const skipped = skipNextBlurCellRef.current;
                                if (
                                  skipped &&
                                  skipped.row === rIdx &&
                                  skipped.col === cIdx
                                ) {
                                  skipNextBlurCellRef.current = null;
                                  return;
                                }
                                commitCellEdit(rIdx, cIdx, draftValue);
                              }}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  skipNextBlurCellRef.current = {
                                    row: rIdx,
                                    col: cIdx,
                                  };
                                  commitCellEdit(rIdx, cIdx, draftValue);
                                  if (rIdx + 1 < tableData.rows.length) {
                                    startEditCell(rIdx + 1, cIdx);
                                  }
                                } else if (e.key === "Tab") {
                                  e.preventDefault();
                                  skipNextBlurCellRef.current = {
                                    row: rIdx,
                                    col: cIdx,
                                  };
                                  commitCellEdit(rIdx, cIdx, draftValue);
                                  const nextCol = e.shiftKey ? cIdx - 1 : cIdx + 1;
                                  if (nextCol >= 0 && nextCol < colCount) {
                                    startEditCell(rIdx, nextCol);
                                  } else if (!e.shiftKey && rIdx + 1 < tableData.rows.length) {
                                    startEditCell(rIdx + 1, 0);
                                  } else if (e.shiftKey && rIdx > 0) {
                                    startEditCell(rIdx - 1, colCount - 1);
                                  }
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  skipNextBlurCellRef.current = {
                                    row: rIdx,
                                    col: cIdx,
                                  };
                                  setEditingCell(null);
                                }
                              }}
                              className={`craft-selectable w-full bg-transparent text-[13px] text-[var(--text-primary)] outline-none ${alignClass}`}
                            />
                          ) : (
                            <div className="flex items-center justify-between gap-1">
                              <span
                                style={{
                                  color:
                                    !cell.text.startsWith("#") && cell.textColor
                                      ? cell.textColor
                                      : undefined,
                                }}
                                className={`craft-selectable min-h-[20px] flex-1 whitespace-pre-wrap break-words ${
                                  cell.text.startsWith("#")
                                    ? "font-craft-mono text-[11.5px] font-semibold text-rose-500"
                                    : "text-[var(--text-primary)]"
                                }`}
                                title={
                                  cell.formula ? `公式: ${cell.formula}` : undefined
                                }
                              >
                                {cell.text || (isEditable ? "" : " ")}
                              </span>
                              {isHeaderRow && isEditable && (
                                <button
                                  type="button"
                                  aria-label={`按第 ${cIdx + 1} 列排序`}
                                  title="按此列排序"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleSortColumn(cIdx);
                                  }}
                                  className="shrink-0 rounded p-0.5 text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] group-hover/cell:opacity-100"
                                >
                                  {sortAscByCol[cIdx] === false ? (
                                    <ArrowUpAZ aria-hidden="true" className="h-3 w-3" />
                                  ) : (
                                    <ArrowDownAZ aria-hidden="true" className="h-3 w-3" />
                                  )}
                                </button>
                              )}
                            </div>
                          )}
                        </CellTag>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </NodeViewWrapper>
  );
}

export const CraftTableBlock = Node.create({
  name: "craftTable",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      tableData: {
        default: () => createDefaultTableData(3, 3),
      },
    };
  },

  parseHTML() {
    return [
      { tag: 'div[data-craft-table-block="true"]' },
      { tag: 'div[data-type="table"]' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-craft-table-block": "true",
        "data-type": "table",
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftTableView, {
      stopEvent: ({ event }) => {
        const target = event.target;
        return (
          target instanceof HTMLElement &&
          Boolean(
            target.closest("input, textarea, select, button, td, th")
          )
        );
      },
      ignoreMutation: () => true,
    });
  },
});
