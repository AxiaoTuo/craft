import { AnimatePresence, motion } from "framer-motion";
import { Check } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  closeCraftContextMenu,
  useContextMenuState,
  type CraftContextMenuItem,
} from "@/hooks/useContextMenu";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";

const VIEWPORT_MARGIN = 10;
const ESTIMATED_MENU_WIDTH = 228;
const ESTIMATED_MENU_HEIGHT = 260;

interface MenuPosition {
  left: number;
  top: number;
  flippedX: boolean;
  flippedY: boolean;
}

function computeClampedPosition(
  anchorX: number,
  anchorY: number,
  width: number,
  height: number
): MenuPosition {
  const viewportW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const viewportH = typeof window !== "undefined" ? window.innerHeight : 800;

  let left = anchorX;
  let flippedX = false;
  if (anchorX + width > viewportW - VIEWPORT_MARGIN) {
    left = anchorX - width;
    flippedX = true;
  }
  left = Math.max(
    VIEWPORT_MARGIN,
    Math.min(left, viewportW - width - VIEWPORT_MARGIN)
  );

  let top = anchorY;
  let flippedY = false;
  if (anchorY + height > viewportH - VIEWPORT_MARGIN) {
    top = anchorY - height;
    flippedY = true;
  }
  top = Math.max(
    VIEWPORT_MARGIN,
    Math.min(top, viewportH - height - VIEWPORT_MARGIN)
  );

  return { left, top, flippedX, flippedY };
}

type ActionMenuItem = Extract<CraftContextMenuItem, { type: "item" }>;

function isSelectableItem(item: CraftContextMenuItem): item is ActionMenuItem {
  return item.type === "item" && !item.disabled;
}

export function CraftContextMenuHost() {
  const menuState = useContextMenuState();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const activeItemIdRef = useRef<string | null>(null);
  const openedAtRef = useRef<number>(0);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [measured, setMeasured] = useState<{
    openId: number;
    position: MenuPosition;
  } | null>(null);

  const selectableItems = useMemo(
    () => menuState.items.filter(isSelectableItem),
    [menuState.items]
  );

  // Compute an immediate synchronous estimate for the current openId until measured in layout effect
  const position = useMemo(() => {
    if (measured && measured.openId === menuState.openId) {
      return measured.position;
    }
    return computeClampedPosition(
      menuState.x,
      menuState.y,
      ESTIMATED_MENU_WIDTH,
      ESTIMATED_MENU_HEIGHT
    );
  }, [measured, menuState.openId, menuState.x, menuState.y]);

  // Reset highlighted index and run exact pre-paint viewport clamping whenever menu opens
  useLayoutEffect(() => {
    if (!menuState.isOpen) {
      activeItemIdRef.current = null;
      setActiveItemId(null);
      return;
    }

    openedAtRef.current = Date.now();
    activeItemIdRef.current = null;
    setActiveItemId(null);
    const el = menuRef.current;
    if (!el) return;
    const width = el.offsetWidth || ESTIMATED_MENU_WIDTH;
    const height = el.offsetHeight || ESTIMATED_MENU_HEIGHT;
    setMeasured({
      openId: menuState.openId,
      position: computeClampedPosition(menuState.x, menuState.y, width, height),
    });
  }, [menuState.isOpen, menuState.openId, menuState.x, menuState.y]);

  const executeItem = useCallback((item: ActionMenuItem) => {
    if (item.disabled) return;
    closeCraftContextMenu();
    item.onSelect();
  }, []);

  // Keyboard navigation + outside click / scroll / resize / blur dismissal
  useEffect(() => {
    if (!menuState.isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeCraftContextMenu();
        return;
      }

      if (selectableItems.length === 0) return;

      const currentId = activeItemIdRef.current;
      const currentIdx = currentId
        ? selectableItems.findIndex((item) => item.id === currentId)
        : -1;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        const nextIdx =
          currentIdx < 0 ? 0 : (currentIdx + 1) % selectableItems.length;
        const nextId = selectableItems[nextIdx]?.id ?? null;
        activeItemIdRef.current = nextId;
        setActiveItemId(nextId);
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        const nextIdx =
          currentIdx <= 0 ? selectableItems.length - 1 : currentIdx - 1;
        const nextId = selectableItems[nextIdx]?.id ?? null;
        activeItemIdRef.current = nextId;
        setActiveItemId(nextId);
        return;
      }

      if (event.key === "Home") {
        event.preventDefault();
        event.stopPropagation();
        const nextId = selectableItems[0]?.id ?? null;
        activeItemIdRef.current = nextId;
        setActiveItemId(nextId);
        return;
      }

      if (event.key === "End") {
        event.preventDefault();
        event.stopPropagation();
        const nextId = selectableItems[selectableItems.length - 1]?.id ?? null;
        activeItemIdRef.current = nextId;
        setActiveItemId(nextId);
        return;
      }

      if (event.key === "Enter" || event.key === " ") {
        if (currentIdx >= 0) {
          const chosen = selectableItems[currentIdx];
          if (chosen) {
            event.preventDefault();
            event.stopPropagation();
            executeItem(chosen);
          }
        }
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current && target && menuRef.current.contains(target)) {
        return;
      }
      closeCraftContextMenu();
    };

    const handleScroll = (event: Event) => {
      if (Date.now() - openedAtRef.current < 120) {
        return;
      }
      const target = event.target as Node | null;
      if (
        !target ||
        target === document ||
        target === document.documentElement ||
        target === document.body
      ) {
        return;
      }
      if (menuRef.current && menuRef.current.contains(target)) {
        return;
      }
      closeCraftContextMenu();
    };

    const handleDismiss = () => {
      closeCraftContextMenu();
    };

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleDismiss);
    window.addEventListener("blur", handleDismiss);

    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleDismiss);
      window.removeEventListener("blur", handleDismiss);
    };
  }, [executeItem, menuState.isOpen, selectableItems]);

  if (typeof document === "undefined") {
    return null;
  }

  const transformOrigin = `${position.flippedY ? "bottom" : "top"} ${
    position.flippedX ? "right" : "left"
  }`;

  return createPortal(
    <AnimatePresence>
      {menuState.isOpen && menuState.items.length > 0 && (
        <motion.div
          ref={menuRef}
          key="craft-context-menu"
          role="menu"
          aria-label="快捷操作菜单"
          aria-orientation="vertical"
          initial={{
            opacity: 0,
            pointerEvents: "auto",
          }}
          animate={{ opacity: 1, pointerEvents: "auto" }}
          exit={{
            opacity: 0,
            pointerEvents: "none",
            transition: { duration: 0.05 },
          }}
          transition={CRAFT_SNAPPY_SPRING}
          onMouseDown={(e) => {
            // Preserve live editor text selection while clicking context actions
            e.preventDefault();
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          style={{
            position: "fixed",
            left: position.left,
            top: position.top,
            transformOrigin,
          }}
          className="z-[120] max-h-[calc(100vh-20px)] min-w-[216px] max-w-[280px] overflow-y-auto rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-1.5 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none outline-none"
        >
          {menuState.items.map((item) => {
            if (item.type === "separator") {
              return (
                <div
                  key={item.id}
                  role="separator"
                  className="mx-1.5 my-1 h-[1px] bg-[var(--border-subtle)]"
                />
              );
            }

            if (item.type === "label") {
              return (
                <div
                  key={item.id}
                  role="presentation"
                  className="px-2.5 pt-1.5 pb-1 text-[10.5px] font-semibold tracking-wide text-[var(--text-muted)] uppercase"
                >
                  {item.label}
                </div>
              );
            }

            const Icon = item.icon;
            const isHighlighted = !item.disabled && activeItemId === item.id;
            const hasLeadingCheckSlot = !Icon && item.checked !== undefined;

            return (
              <button
                key={item.id}
                type="button"
                role={item.checked !== undefined ? "menuitemcheckbox" : "menuitem"}
                aria-checked={
                  item.checked !== undefined ? item.checked : undefined
                }
                aria-disabled={item.disabled || undefined}
                disabled={item.disabled}
                onMouseEnter={() => {
                  if (!item.disabled) {
                    activeItemIdRef.current = item.id;
                    setActiveItemId(item.id);
                  }
                }}
                onMouseLeave={() => {
                  setActiveItemId((prev) => {
                    const next = prev === item.id ? null : prev;
                    activeItemIdRef.current = next;
                    return next;
                  });
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  executeItem(item);
                }}
                className={`flex min-h-[30px] w-full items-center gap-2 rounded-[8px] px-2.5 py-1 text-[12.5px] font-medium transition-colors outline-none ${
                  item.disabled
                    ? "pointer-events-none opacity-40"
                    : item.destructive
                    ? isHighlighted
                      ? "bg-rose-500/12 text-rose-500 dark:bg-rose-500/18 dark:text-rose-400"
                      : "text-rose-500 dark:text-rose-400"
                    : isHighlighted
                    ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                    : "text-[var(--text-primary)]"
                }`}
              >
                {Icon ? (
                  <Icon
                    aria-hidden="true"
                    className={`h-3.5 w-3.5 shrink-0 ${
                      item.destructive
                        ? "opacity-90"
                        : isHighlighted
                        ? "text-[var(--craft-accent)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  />
                ) : hasLeadingCheckSlot ? (
                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                    {item.checked && (
                      <Check
                        aria-hidden="true"
                        className="h-3.5 w-3.5 stroke-[2.4] text-[var(--craft-accent)]"
                      />
                    )}
                  </span>
                ) : null}

                <span className="min-w-0 flex-1 truncate text-left">
                  {item.label}
                </span>

                {Icon && item.checked && (
                  <Check
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 stroke-[2.4] text-[var(--craft-accent)]"
                  />
                )}

                {item.shortcut && (
                  <kbd
                    className={`ml-1.5 shrink-0 font-craft-mono text-[10.5px] ${
                      item.destructive
                        ? "opacity-65"
                        : isHighlighted
                        ? "text-[var(--craft-accent)] opacity-80"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    {item.shortcut}
                  </kbd>
                )}
              </button>
            );
          })}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
