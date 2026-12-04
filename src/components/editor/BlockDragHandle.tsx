import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowDown,
  ArrowUp,
  CheckSquare,
  ClipboardCopy,
  Code2,
  CopyPlus,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  Layers,
  List,
  ListOrdered,
  Quote,
  Sparkles,
  Square,
  Trash2,
  Type,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createBlockId, generateRankBetween } from "@/lib/fractionalRank";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { useAppStore } from "@/store/useAppStore";

interface HoveredBlockTarget {
  blockId: string | null;
  /** Position of the top-level child of doc */
  topPos: number;
  topIndex: number;
  topNodeSize: number;
  /** If hovering a specific li inside a multi-item list */
  itemPos: number | null;
  itemIndex: number | null;
  itemNodeSize: number | null;
  parentListType: string | null;
  /** Offset relative to editorShellRef for positioning the handle */
  handleTop: number;
  domEl: HTMLElement;
}

interface DropIndicatorState {
  left: number;
  top: number;
  width: number;
  targetDocPos: number;
  isInsideSameList: boolean;
}

interface BlockDragHandleProps {
  docId: string;
  editor: Editor | null;
  editorShellRef: React.RefObject<HTMLDivElement | null>;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  onAnnounce: (message: string) => void;
  multiSelectActive?: boolean;
  onShiftSelectBlock?: (blockId: string) => void;
}

function extractNodeRank(node: PMNode): string | null {
  if (typeof node.attrs?.rank === "string" && node.attrs.rank.length > 0) {
    return node.attrs.rank;
  }
  if (
    (node.type.name === "taskList" ||
      node.type.name === "bulletList" ||
      node.type.name === "orderedList") &&
    node.childCount > 0
  ) {
    const first = node.firstChild;
    if (first && typeof first.attrs?.rank === "string" && first.attrs.rank.length > 0) {
      return first.attrs.rank;
    }
  }
  return null;
}

function extractNodeTailRank(node: PMNode): string | null {
  if (
    (node.type.name === "taskList" ||
      node.type.name === "bulletList" ||
      node.type.name === "orderedList") &&
    node.childCount > 0
  ) {
    const last = node.lastChild;
    if (last && typeof last.attrs?.rank === "string" && last.attrs.rank.length > 0) {
      return last.attrs.rank;
    }
  }
  return extractNodeRank(node);
}

export function BlockDragHandle({
  docId,
  editor,
  editorShellRef,
  scrollContainerRef,
  onAnnounce,
  multiSelectActive = false,
  onShiftSelectBlock,
}: BlockDragHandleProps) {
  const selectBlock = useAppStore((s) => s.selectBlock);
  const convertBlockToCard = useAppStore((s) => s.convertBlockToCard);
  const isEditable = Boolean(editor?.isEditable);

  const [hovered, setHovered] = useState<HoveredBlockTarget | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<{
    left: number;
    top: number;
    placeAbove: boolean;
    target: HoveredBlockTarget;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [dropIndicator, setDropIndicator] = useState<DropIndicatorState | null>(
    null
  );

  const handleButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const activeDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    hasMovedPastThreshold: boolean;
    source: HoveredBlockTarget;
    lastClientY: number;
    rafId: number | null;
  } | null>(null);
  const currentDropRef = useRef<DropIndicatorState | null>(null);

  /**
   * Maps all top-level ProseMirror blocks (and individual list items when multi-item)
   * to their live DOM elements for accurate midpoint hit-testing.
   */
  const collectTopLevelBlocks = useCallback(() => {
    if (!editor || editor.isDestroyed) return [];
    const { doc } = editor.state;
    const entries: Array<{
      topIndex: number;
      topPos: number;
      topNode: PMNode;
      domEl: HTMLElement;
      rect: DOMRect;
    }> = [];

    let offset = 0;
    for (let i = 0; i < doc.childCount; i += 1) {
      const child = doc.child(i);
      const pos = offset;
      offset += child.nodeSize;

      const domNode = editor.view.nodeDOM(pos);
      if (domNode instanceof HTMLElement) {
        entries.push({
          topIndex: i,
          topPos: pos,
          topNode: child,
          domEl: domNode,
          rect: domNode.getBoundingClientRect(),
        });
      }
    }
    return entries;
  }, [editor]);

  const resolveHoveredAtClientY = useCallback(
    (clientY: number): HoveredBlockTarget | null => {
      const shell = editorShellRef.current;
      if (!editor || !shell) return null;

      const shellRect = shell.getBoundingClientRect();
      const topBlocks = collectTopLevelBlocks();
      if (topBlocks.length === 0) return null;

      // Find top-level block containing clientY (with 6px vertical tolerance)
      let matched = topBlocks.find(
        (b) => clientY >= b.rect.top - 6 && clientY <= b.rect.bottom + 6
      );

      if (!matched) {
        // Snap to nearest if inside editor vertical range
        const first = topBlocks[0];
        const last = topBlocks[topBlocks.length - 1];
        if (first && clientY < first.rect.top && clientY >= first.rect.top - 20) {
          matched = first;
        } else if (
          last &&
          clientY > last.rect.bottom &&
          clientY <= last.rect.bottom + 20
        ) {
          matched = last;
        }
      }

      if (!matched) return null;

      const { topNode, topPos, topIndex, domEl, rect } = matched;
      const isListWrapper =
        topNode.type.name === "taskList" ||
        topNode.type.name === "bulletList" ||
        topNode.type.name === "orderedList";

      if (isListWrapper && topNode.childCount >= 1) {
        let itemOffset = topPos + 1;
        for (let idx = 0; idx < topNode.childCount; idx += 1) {
          const itemNode = topNode.child(idx);
          const currentItemPos = itemOffset;
          itemOffset += itemNode.nodeSize;

          const itemDom = editor.view.nodeDOM(currentItemPos);
          if (itemDom instanceof HTMLElement) {
            const itemRect = itemDom.getBoundingClientRect();
            if (
              clientY >= itemRect.top - 4 &&
              clientY <= itemRect.bottom + 4
            ) {
              return {
                blockId:
                  typeof itemNode.attrs?.blockId === "string"
                    ? itemNode.attrs.blockId
                    : null,
                topPos,
                topIndex,
                topNodeSize: topNode.nodeSize,
                itemPos: topNode.childCount > 1 ? currentItemPos : null,
                itemIndex: topNode.childCount > 1 ? idx : null,
                itemNodeSize:
                  topNode.childCount > 1 ? itemNode.nodeSize : null,
                parentListType: topNode.type.name,
                handleTop: itemRect.top - shellRect.top + 2,
                domEl: itemDom,
              };
            }
          }
        }
      }

      return {
        blockId:
          typeof topNode.attrs?.blockId === "string"
            ? topNode.attrs.blockId
            : null,
        topPos,
        topIndex,
        topNodeSize: topNode.nodeSize,
        itemPos: null,
        itemIndex: null,
        itemNodeSize: null,
        parentListType: null,
        handleTop: rect.top - shellRect.top + 3,
        domEl,
      };
    },
    [collectTopLevelBlocks, editor, editorShellRef]
  );

  // Track pointer movement across the editor shell (including left gutter)
  useEffect(() => {
    const shell = editorShellRef.current;
    if (!shell || !editor || !isEditable || multiSelectActive) {
      setHovered(null);
      if (multiSelectActive || !isEditable) {
        setMenuAnchor(null);
      }
      return;
    }

    const onPointerMove = (e: PointerEvent) => {
      if (activeDragRef.current || menuAnchor) return;
      const resolved = resolveHoveredAtClientY(e.clientY);
      setHovered(resolved);
    };

    const onPointerLeave = () => {
      if (activeDragRef.current || menuAnchor) return;
      setHovered(null);
    };

    shell.addEventListener("pointermove", onPointerMove);
    shell.addEventListener("pointerleave", onPointerLeave);
    return () => {
      shell.removeEventListener("pointermove", onPointerMove);
      shell.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [
    editor,
    editorShellRef,
    isEditable,
    menuAnchor,
    multiSelectActive,
    resolveHoveredAtClientY,
  ]);

  /**
   * Computes drop indicator using layout midpoints (modern-web-guidance `drag-and-drop`).
   */
  const updateDropTargetForClientY = useCallback(
    (clientY: number, source: HoveredBlockTarget) => {
      if (!editor) return;
      const topBlocks = collectTopLevelBlocks();
      if (topBlocks.length === 0) return;

      const proseRect = editor.view.dom.getBoundingClientRect();

      // If dragging a single item inside a multi-item list, check if hovering within that same list first
      if (
        source.itemPos !== null &&
        source.itemIndex !== null &&
        source.parentListType !== null
      ) {
        const parentListEntry = topBlocks[source.topIndex];
        if (
          parentListEntry &&
          clientY >= parentListEntry.rect.top - 4 &&
          clientY <= parentListEntry.rect.bottom + 4
        ) {
          const listNode = parentListEntry.topNode;
          const items: Array<{
            idx: number;
            pos: number;
            node: PMNode;
            rect: DOMRect;
          }> = [];
          let offset = parentListEntry.topPos + 1;
          for (let i = 0; i < listNode.childCount; i += 1) {
            const child = listNode.child(i);
            const pos = offset;
            offset += child.nodeSize;
            const dom = editor.view.nodeDOM(pos);
            if (dom instanceof HTMLElement) {
              items.push({
                idx: i,
                pos,
                node: child,
                rect: dom.getBoundingClientRect(),
              });
            }
          }

          let insertItemIdx = items.length;
          for (const item of items) {
            const midY = item.rect.top + item.rect.height / 2;
            if (clientY < midY) {
              insertItemIdx = item.idx;
              break;
            }
          }

          // Skip no-op drop on own slot
          if (
            insertItemIdx === source.itemIndex ||
            insertItemIdx === source.itemIndex + 1
          ) {
            currentDropRef.current = null;
            setDropIndicator(null);
            return;
          }

          const targetDocPos =
            insertItemIdx < items.length
              ? (items[insertItemIdx]?.pos ?? parentListEntry.topPos + 1)
              : parentListEntry.topPos + parentListEntry.topNode.nodeSize - 1;

          const lineY =
            insertItemIdx === 0
              ? (items[0]?.rect.top ?? parentListEntry.rect.top) - 2
              : insertItemIdx >= items.length
              ? (items[items.length - 1]?.rect.bottom ??
                  parentListEntry.rect.bottom) + 2
              : ((items[insertItemIdx - 1]?.rect.bottom ?? 0) +
                  (items[insertItemIdx]?.rect.top ?? 0)) /
                2;

          const nextIndicator: DropIndicatorState = {
            left: proseRect.left,
            top: lineY,
            width: proseRect.width,
            targetDocPos,
            isInsideSameList: true,
          };
          currentDropRef.current = nextIndicator;
          setDropIndicator(nextIndicator);
          return;
        }
      }

      // Top-level block insertion midpoint calculation
      let insertIndex = topBlocks.length;
      for (const blk of topBlocks) {
        const midY = blk.rect.top + blk.rect.height / 2;
        if (clientY < midY) {
          insertIndex = blk.topIndex;
          break;
        }
      }

      // Skip no-op drop when dragging a whole top-level block onto its own slot
      if (
        source.itemPos === null &&
        (insertIndex === source.topIndex || insertIndex === source.topIndex + 1)
      ) {
        currentDropRef.current = null;
        setDropIndicator(null);
        return;
      }

      const targetDocPos =
        insertIndex < topBlocks.length
          ? (topBlocks[insertIndex]?.topPos ?? 0)
          : editor.state.doc.content.size;

      const lineY =
        insertIndex === 0
          ? (topBlocks[0]?.rect.top ?? 0) - 4
          : insertIndex >= topBlocks.length
          ? (topBlocks[topBlocks.length - 1]?.rect.bottom ?? 0) + 4
          : ((topBlocks[insertIndex - 1]?.rect.bottom ?? 0) +
              (topBlocks[insertIndex]?.rect.top ?? 0)) /
            2;

      const nextIndicator: DropIndicatorState = {
        left: proseRect.left,
        top: lineY,
        width: proseRect.width,
        targetDocPos,
        isInsideSameList: false,
      };
      currentDropRef.current = nextIndicator;
      setDropIndicator(nextIndicator);
    },
    [collectTopLevelBlocks, editor]
  );

  const cleanupDragSession = useCallback(() => {
    const session = activeDragRef.current;
    if (session?.rafId !== null && session?.rafId !== undefined) {
      window.cancelAnimationFrame(session.rafId);
    }
    if (session?.source.domEl) {
      session.source.domEl.removeAttribute("data-craft-dragging");
    }
    activeDragRef.current = null;
    currentDropRef.current = null;
    setIsDragging(false);
    setDropIndicator(null);
    document.documentElement.classList.remove("craft-is-dragging-block");
  }, []);

  /**
   * Executes atomic ProseMirror block move + smooth FLIP animation on siblings.
   */
  const commitDropMove = useCallback(
    (source: HoveredBlockTarget, drop: DropIndicatorState) => {
      if (!editor) return;

      // Capture old rects for FLIP animation
      const beforeRects = new Map<string, DOMRect>();
      editor.state.doc.descendants((node, pos) => {
        const id = node.attrs?.blockId;
        if (typeof id === "string" && id.length > 0) {
          const dom = editor.view.nodeDOM(pos);
          if (dom instanceof HTMLElement) {
            beforeRects.set(id, dom.getBoundingClientRect());
          }
        }
        return true;
      });

      const { state, view } = editor;

      if (source.itemPos !== null && source.itemNodeSize !== null) {
        const itemNode = state.doc.nodeAt(source.itemPos);
        const listNode = state.doc.nodeAt(source.topPos);
        if (!itemNode || !listNode) return;

        if (drop.isInsideSameList) {
          let tr = state.tr.delete(
            source.itemPos,
            source.itemPos + source.itemNodeSize
          );
          const mappedPos = tr.mapping.map(drop.targetDocPos);
          // Compute O(1) Fractional Indexing rank between neighboring items in list
          const $pos = tr.doc.resolve(mappedPos);
          const prevNode = $pos.nodeBefore;
          const nextNode = $pos.nodeAfter;
          const nextRank = generateRankBetween(
            prevNode ? extractNodeTailRank(prevNode) : null,
            nextNode ? extractNodeRank(nextNode) : null
          );
          const rankedItem = itemNode.type.create(
            { ...itemNode.attrs, rank: nextRank },
            itemNode.content,
            itemNode.marks
          );
          tr = tr.insert(mappedPos, rankedItem);
          view.dispatch(tr);
        } else {
          let tr = state.tr.delete(
            source.itemPos,
            source.itemPos + source.itemNodeSize
          );
          const mappedPos = tr.mapping.map(drop.targetDocPos);
          const $pos = tr.doc.resolve(mappedPos);
          const prevNode = $pos.nodeBefore;
          const nextNode = $pos.nodeAfter;
          const nextRank = generateRankBetween(
            prevNode ? extractNodeTailRank(prevNode) : null,
            nextNode ? extractNodeRank(nextNode) : null
          );
          const rankedItem = itemNode.type.create(
            { ...itemNode.attrs, rank: nextRank },
            itemNode.content,
            itemNode.marks
          );
          const wrappedList = listNode.type.create(
            { ...listNode.attrs, blockId: createBlockId() },
            [rankedItem]
          );
          tr = tr.insert(mappedPos, wrappedList);
          view.dispatch(tr);
        }
      } else {
        const sourceNode = state.doc.nodeAt(source.topPos);
        if (!sourceNode) return;

        let tr = state.tr.delete(
          source.topPos,
          source.topPos + sourceNode.nodeSize
        );
        const mappedPos = tr.mapping.map(drop.targetDocPos);
        const $pos = tr.doc.resolve(mappedPos);
        const prevNode = $pos.nodeBefore;
        const nextNode = $pos.nodeAfter;
        const nextRank = generateRankBetween(
          prevNode ? extractNodeTailRank(prevNode) : null,
          nextNode ? extractNodeRank(nextNode) : null
        );
        const movedNode = sourceNode.type.create(
          { ...sourceNode.attrs, rank: nextRank },
          sourceNode.content,
          sourceNode.marks
        );
        tr = tr.insert(mappedPos, movedNode);
        if (!movedNode.isAtom) {
          const focusPos = Math.min(mappedPos + 1, tr.doc.content.size);
          tr = tr.setSelection(
            TextSelection.near(tr.doc.resolve(focusPos), 1)
          );
        }
        view.dispatch(tr);
      }

      // Run FLIP settle animation if user does not prefer reduced motion
      const prefersReduced = window.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches;
      if (!prefersReduced) {
        window.requestAnimationFrame(() => {
          editor.state.doc.descendants((node, pos) => {
            const id = node.attrs?.blockId;
            if (typeof id === "string" && beforeRects.has(id)) {
              const oldRect = beforeRects.get(id);
              const dom = editor.view.nodeDOM(pos);
              if (oldRect && dom instanceof HTMLElement) {
                const newRect = dom.getBoundingClientRect();
                const deltaY = oldRect.top - newRect.top;
                if (Math.abs(deltaY) > 2) {
                  dom.animate(
                    [
                      { transform: `translateY(${deltaY}px)` },
                      { transform: "translateY(0px)" },
                    ],
                    {
                      duration: 240,
                      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                    }
                  );
                }
              }
            }
            return true;
          });
        });
      }

      if (source.blockId) {
        selectBlock(source.blockId);
      }
      onAnnounce("已完成内容块顺序调整");
    },
    [editor, onAnnounce, selectBlock]
  );

  // Global drag pointermove / pointerup / Escape listeners while drag session is active
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const session = activeDragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;

      session.lastClientY = e.clientY;
      const dist = Math.hypot(
        e.clientX - session.startX,
        e.clientY - session.startY
      );

      if (!session.hasMovedPastThreshold && dist > 4) {
        session.hasMovedPastThreshold = true;
        setIsDragging(true);
        setMenuAnchor(null);
        session.source.domEl.setAttribute("data-craft-dragging", "true");
        document.documentElement.classList.add("craft-is-dragging-block");
      }

      if (session.hasMovedPastThreshold) {
        updateDropTargetForClientY(e.clientY, session.source);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const session = activeDragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;

      if (!session.hasMovedPastThreshold) {
        // Click on Drag Handle -> Open Craft Block Action Menu!
        const source = session.source;
        cleanupDragSession();
        if (source.blockId) {
          selectBlock(source.blockId);
        }
        const btnRect = handleButtonRef.current?.getBoundingClientRect();
        if (btnRect) {
          const menuHeight = 340;
          const placeAbove =
            btnRect.bottom + menuHeight > window.innerHeight - 16 &&
            btnRect.top > menuHeight;
          setMenuAnchor({
            left: Math.max(12, btnRect.left),
            top: placeAbove ? btnRect.top - 6 : btnRect.bottom + 6,
            placeAbove,
            target: source,
          });
        }
        return;
      }

      const drop = currentDropRef.current;
      const source = session.source;
      cleanupDragSession();

      if (drop) {
        commitDropMove(source, drop);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && activeDragRef.current) {
        e.preventDefault();
        cleanupDragSession();
        onAnnounce("已取消内容块拖拽移动");
      } else if (e.key === "Escape" && menuAnchor) {
        e.preventDefault();
        setMenuAnchor(null);
        handleButtonRef.current?.focus({ preventScroll: true });
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    cleanupDragSession,
    commitDropMove,
    menuAnchor,
    onAnnounce,
    selectBlock,
    updateDropTargetForClientY,
  ]);

  // Edge auto-scroll loop while dragging near top/bottom of `.craft-scroll`
  useEffect(() => {
    if (!isDragging) return;
    let rafId = 0;
    let lastTime = performance.now();

    const step = (now: number) => {
      const dt = Math.min(32, now - lastTime) / 1000;
      lastTime = now;

      const session = activeDragRef.current;
      const scroller = scrollContainerRef.current;
      if (session && scroller) {
        const rect = scroller.getBoundingClientRect();
        const zone = Math.min(84, rect.height / 3);
        let velocity = 0;

        if (session.lastClientY < rect.top + zone) {
          const ratio = Math.min(
            1.5,
            (rect.top + zone - session.lastClientY) / zone
          );
          velocity = -420 * ratio;
        } else if (session.lastClientY > rect.bottom - zone) {
          const ratio = Math.min(
            1.5,
            (session.lastClientY - (rect.bottom - zone)) / zone
          );
          velocity = 420 * ratio;
        }

        if (velocity !== 0) {
          scroller.scrollTop += velocity * dt;
          updateDropTargetForClientY(session.lastClientY, session.source);
        }
      }

      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [isDragging, scrollContainerRef, updateDropTargetForClientY]);

  // Light-dismiss Block Action Menu on outside pointerdown
  useEffect(() => {
    if (!menuAnchor) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (menuRef.current && target && menuRef.current.contains(target)) return;
      if (
        handleButtonRef.current &&
        target &&
        handleButtonRef.current.contains(target)
      ) {
        return;
      }
      setMenuAnchor(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [menuAnchor]);

  if (!editor) return null;

  const activeTarget = menuAnchor?.target ?? hovered;

  const focusTargetForCommand = (target: HoveredBlockTarget) => {
    const pos = target.itemPos !== null ? target.itemPos + 1 : target.topPos + 1;
    const clamped = Math.min(pos, editor.state.doc.content.size);
    const node = editor.state.doc.nodeAt(target.topPos);
    if (node && !node.isAtom) {
      const resolved = editor.state.doc.resolve(clamped);
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.near(resolved, 1))
      );
    }
  };

  const handleTurnInto = (
    target: HoveredBlockTarget,
    action: (ed: Editor) => void
  ) => {
    focusTargetForCommand(target);
    action(editor);
    setMenuAnchor(null);
  };

  const handleDeleteBlock = (target: HoveredBlockTarget) => {
    const { state, view } = editor;
    if (target.itemPos !== null && target.itemNodeSize !== null) {
      view.dispatch(
        state.tr.delete(target.itemPos, target.itemPos + target.itemNodeSize)
      );
    } else {
      const node = state.doc.nodeAt(target.topPos);
      if (node) {
        view.dispatch(
          state.tr.delete(target.topPos, target.topPos + node.nodeSize)
        );
      }
    }
    setMenuAnchor(null);
    setHovered(null);
    onAnnounce("已删除内容块");
  };

  const handleDuplicateBlock = (target: HoveredBlockTarget) => {
    const { state, view } = editor;
    if (target.itemPos !== null && target.itemNodeSize !== null) {
      const itemNode = state.doc.nodeAt(target.itemPos);
      if (itemNode) {
        const cloned = itemNode.type.create(
          { ...itemNode.attrs, blockId: createBlockId() },
          itemNode.content,
          itemNode.marks
        );
        view.dispatch(
          state.tr.insert(target.itemPos + itemNode.nodeSize, cloned)
        );
      }
    } else {
      const topNode = state.doc.nodeAt(target.topPos);
      if (topNode) {
        const cloned = topNode.type.create(
          { ...topNode.attrs, blockId: createBlockId() },
          topNode.content,
          topNode.marks
        );
        view.dispatch(
          state.tr.insert(target.topPos + topNode.nodeSize, cloned)
        );
      }
    }
    setMenuAnchor(null);
    onAnnounce("已在下方复制块副本");
  };

  const handleCopyPlainText = async (target: HoveredBlockTarget) => {
    const node =
      target.itemPos !== null
        ? editor.state.doc.nodeAt(target.itemPos)
        : editor.state.doc.nodeAt(target.topPos);
    if (node) {
      try {
        await navigator.clipboard.writeText(node.textContent);
        onAnnounce("已复制块纯文本到剪贴板");
      } catch {
        onAnnounce("复制失败");
      }
    }
    setMenuAnchor(null);
  };

  const handleKeyboardStepMove = (
    target: HoveredBlockTarget,
    direction: -1 | 1
  ) => {
    const topBlocks = collectTopLevelBlocks();
    const nextIdx = target.topIndex + direction;
    if (nextIdx < 0 || nextIdx >= topBlocks.length) {
      setMenuAnchor(null);
      return;
    }

    const neighbor = topBlocks[nextIdx];
    if (!neighbor) return;

    const targetDocPos =
      direction === -1
        ? neighbor.topPos
        : neighbor.topPos + neighbor.topNode.nodeSize;

    commitDropMove(
      { ...target, itemPos: null, itemIndex: null, itemNodeSize: null },
      {
        left: 0,
        top: 0,
        width: 0,
        targetDocPos,
        isInsideSameList: false,
      }
    );
    setMenuAnchor(null);
  };

  return (
    <>
      {/* Left Floating Craft Grip Handle */}
      <AnimatePresence>
        {activeTarget && (
          <motion.button
            ref={handleButtonRef}
            key="craft-block-drag-handle"
            type="button"
            aria-label="拖拽排序或点击打开块操作菜单"
            aria-expanded={Boolean(menuAnchor)}
            initial={{ opacity: 0, scale: 0.88 }}
            animate={{
              opacity: menuAnchor || isDragging ? 1 : 0.72,
              scale: 1,
              top: activeTarget.handleTop,
            }}
            exit={{ opacity: 0, scale: 0.88 }}
            whileHover={{ opacity: 1, scale: 1.05 }}
            transition={CRAFT_SNAPPY_SPRING}
            onPointerDown={(e) => {
              if (!isEditable || e.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              if (e.shiftKey && activeTarget.blockId && onShiftSelectBlock) {
                onShiftSelectBlock(activeTarget.blockId);
                return;
              }
              e.currentTarget.setPointerCapture(e.pointerId);
              activeDragRef.current = {
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                hasMovedPastThreshold: false,
                source: activeTarget,
                lastClientY: e.clientY,
                rafId: null,
              };
            }}
            className={`craft-drag-handle-btn absolute left-3 z-20 flex min-h-[24px] min-w-[24px] items-center justify-center rounded-[6px] text-[var(--text-muted)] transition-colors sm:left-5 ${
              menuAnchor
                ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                : "hover:bg-black/[0.06] hover:text-[var(--text-primary)] dark:hover:bg-white/[0.08]"
            }`}
          >
            <GripVertical aria-hidden="true" className="h-4 w-4" />
          </motion.button>
        )}
      </AnimatePresence>

      {/* Glowing Craft Drop Insertion Line Portal */}
      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {isDragging && dropIndicator && (
              <motion.div
                key="craft-drop-indicator-line"
                initial={{ opacity: 0, scaleX: 0.96 }}
                animate={{ opacity: 1, scaleX: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.12 }}
                style={{
                  position: "fixed",
                  left: dropIndicator.left,
                  top: dropIndicator.top - 1.25,
                  width: dropIndicator.width,
                }}
                className="pointer-events-none z-50 flex items-center"
              >
                <span className="-ml-1.5 h-2.5 w-2.5 shrink-0 rounded-full border-2 border-[var(--craft-accent)] bg-[var(--bg-elevated)] shadow-xs" />
                <span className="h-[2.5px] flex-1 rounded-full bg-[var(--craft-accent)] shadow-[0_0_8px_var(--craft-accent)]" />
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}

      {/* Frosted Glass Craft Block Action Menu Portal */}
      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {menuAnchor && (
              <motion.div
                ref={menuRef}
                key="craft-block-action-menu"
                role="dialog"
                aria-label="块操作菜单"
                initial={{
                  opacity: 0,
                  scale: 0.94,
                  y: menuAnchor.placeAbove ? 6 : -6,
                }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95 }}
                transition={CRAFT_SNAPPY_SPRING}
                style={{
                  position: "fixed",
                  left: menuAnchor.left,
                  top: menuAnchor.top,
                  transformOrigin: menuAnchor.placeAbove
                    ? "bottom left"
                    : "top left",
                }}
                className={`z-50 w-[224px] overflow-hidden rounded-[13px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-1.5 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none ${
                  menuAnchor.placeAbove ? "-translate-y-full" : ""
                }`}
              >
                {/* Craft Signature Soul Action: Turn Block into Subpage Card */}
                <button
                  type="button"
                  onClick={() => {
                    const convertedId = convertBlockToCard(
                      docId,
                      menuAnchor.target.blockId,
                      false
                    );
                    setMenuAnchor(null);
                    setHovered(null);
                    if (convertedId) {
                      onAnnounce("已将该内容块转换为子页面卡片");
                    }
                  }}
                  className="mb-1.5 flex min-h-[34px] w-full items-center justify-between rounded-[9px] border border-amber-500/25 bg-amber-500/[0.08] px-2.5 text-[12px] font-semibold text-amber-700 transition-colors hover:bg-amber-500/[0.15] dark:border-amber-400/25 dark:bg-amber-400/[0.11] dark:text-amber-300"
                >
                  <span className="flex items-center gap-2">
                    <Layers aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                    <span>转为子页面卡片</span>
                  </span>
                  <kbd className="font-craft-mono text-[10px] opacity-75">
                    ⌘⇧G
                  </kbd>
                </button>

                <div className="px-2 py-1 text-[10px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                  转换块类型 (Turn Into)
                </div>

                <div className="grid grid-cols-2 gap-0.5">
                  <BlockMenuAction
                    icon={Type}
                    label="正文"
                    onClick={() =>
                      handleTurnInto(menuAnchor.target, (ed) =>
                        ed
                          .chain()
                          .focus()
                          .setParagraph()
                          .updateAttributes("paragraph", { hierarchy: "body" })
                          .run()
                      )
                    }
                  />
                  <BlockMenuAction
                    icon={Heading1}
                    label="标题 1"
                    onClick={() =>
                      handleTurnInto(menuAnchor.target, (ed) =>
                        ed
                          .chain()
                          .focus()
                          .setHeading({ level: 1 })
                          .updateAttributes("heading", { hierarchy: "title" })
                          .run()
                      )
                    }
                  />
                  <BlockMenuAction
                    icon={Heading2}
                    label="标题 2"
                    onClick={() =>
                      handleTurnInto(menuAnchor.target, (ed) =>
                        ed
                          .chain()
                          .focus()
                          .setHeading({ level: 2 })
                          .updateAttributes("heading", {
                            hierarchy: "subtitle",
                          })
                          .run()
                      )
                    }
                  />
                  <BlockMenuAction
                    icon={Heading3}
                    label="标题 3"
                    onClick={() =>
                      handleTurnInto(menuAnchor.target, (ed) =>
                        ed
                          .chain()
                          .focus()
                          .setHeading({ level: 3 })
                          .updateAttributes("heading", { hierarchy: "heading" })
                          .run()
                      )
                    }
                  />
                  <BlockMenuAction
                    icon={CheckSquare}
                    label="待办项"
                    onClick={() =>
                      handleTurnInto(menuAnchor.target, (ed) =>
                        ed.chain().focus().toggleTaskList().run()
                      )
                    }
                  />
                  <BlockMenuAction
                    icon={List}
                    label="无序列表"
                    onClick={() =>
                      handleTurnInto(menuAnchor.target, (ed) =>
                        ed.chain().focus().toggleBulletList().run()
                      )
                    }
                  />
                  <BlockMenuAction
                    icon={ListOrdered}
                    label="有序列表"
                    onClick={() =>
                      handleTurnInto(menuAnchor.target, (ed) =>
                        ed.chain().focus().toggleOrderedList().run()
                      )
                    }
                  />
                  <BlockMenuAction
                    icon={Quote}
                    label="引用块"
                    onClick={() =>
                      handleTurnInto(menuAnchor.target, (ed) =>
                        ed.chain().focus().toggleBlockquote().run()
                      )
                    }
                  />
                  <BlockMenuAction
                    icon={Code2}
                    label="代码块"
                    onClick={() =>
                      handleTurnInto(menuAnchor.target, (ed) =>
                        ed
                          .chain()
                          .focus()
                          .toggleCodeBlock({ language: "typescript" })
                          .run()
                      )
                    }
                  />
                  <BlockMenuAction
                    icon={Sparkles}
                    label="Focus 线"
                    onClick={() => {
                      const pos =
                        menuAnchor.target.itemPos ?? menuAnchor.target.topPos;
                      const node = editor.state.doc.nodeAt(pos);
                      if (node) {
                        const nextDec =
                          node.attrs.decoration === "focus" ? "none" : "focus";
                        editor.view.dispatch(
                          editor.state.tr.setNodeMarkup(pos, undefined, {
                            ...node.attrs,
                            decoration: nextDec,
                          })
                        );
                      }
                      setMenuAnchor(null);
                    }}
                  />
                </div>

                <hr className="my-1.5 border-[var(--border-subtle)]" />

                {/* Accessible Keyboard Reorder Controls + Block Card */}
                <div className="space-y-0.5">
                  <BlockMenuRow
                    icon={Square}
                    label="切换 Block 底色卡片"
                    onClick={() => {
                      const pos =
                        menuAnchor.target.itemPos ?? menuAnchor.target.topPos;
                      const node = editor.state.doc.nodeAt(pos);
                      if (node) {
                        const nextDec =
                          node.attrs.decoration === "block" ? "none" : "block";
                        editor.view.dispatch(
                          editor.state.tr.setNodeMarkup(pos, undefined, {
                            ...node.attrs,
                            decoration: nextDec,
                          })
                        );
                      }
                      setMenuAnchor(null);
                    }}
                  />
                  <div className="grid grid-cols-2 gap-0.5">
                    <BlockMenuAction
                      icon={ArrowUp}
                      label="上移一块"
                      disabled={menuAnchor.target.topIndex <= 0}
                      onClick={() =>
                        handleKeyboardStepMove(menuAnchor.target, -1)
                      }
                    />
                    <BlockMenuAction
                      icon={ArrowDown}
                      label="下移一块"
                      disabled={
                        menuAnchor.target.topIndex >=
                        editor.state.doc.childCount - 1
                      }
                      onClick={() =>
                        handleKeyboardStepMove(menuAnchor.target, 1)
                      }
                    />
                  </div>
                </div>

                <hr className="my-1.5 border-[var(--border-subtle)]" />

                <div className="space-y-0.5">
                  <BlockMenuRow
                    icon={CopyPlus}
                    label="在下方复制块副本"
                    onClick={() => handleDuplicateBlock(menuAnchor.target)}
                  />
                  <BlockMenuRow
                    icon={ClipboardCopy}
                    label="复制纯文本内容"
                    onClick={() => void handleCopyPlainText(menuAnchor.target)}
                  />
                  <BlockMenuRow
                    icon={Trash2}
                    label="删除此内容块"
                    destructive
                    onClick={() => handleDeleteBlock(menuAnchor.target)}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
}

function BlockMenuAction({
  icon: Icon,
  label,
  disabled,
  onClick,
}: {
  icon: typeof Type;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex min-h-[29px] items-center gap-1.5 rounded-[7px] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--craft-accent-soft)] hover:text-[var(--craft-accent)] disabled:pointer-events-none disabled:opacity-35"
    >
      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

function BlockMenuRow({
  icon: Icon,
  label,
  destructive,
  onClick,
}: {
  icon: typeof Type;
  label: string;
  destructive?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex min-h-[30px] w-full items-center gap-2 rounded-[8px] px-2.5 text-[12px] font-medium transition-colors ${
        destructive
          ? "text-rose-500 hover:bg-rose-500/12"
          : "text-[var(--text-primary)] hover:bg-[var(--craft-accent-soft)] hover:text-[var(--craft-accent)]"
      }`}
    >
      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span>{label}</span>
    </button>
  );
}
