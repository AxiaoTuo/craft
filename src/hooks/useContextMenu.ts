import type { ComponentType, MouseEvent as ReactMouseEvent } from "react";
import { useSyncExternalStore } from "react";

export type CraftContextMenuItem =
  | {
      type: "item";
      id: string;
      label: string;
      icon?: ComponentType<{ className?: string }>;
      shortcut?: string;
      destructive?: boolean;
      disabled?: boolean;
      checked?: boolean;
      onSelect: () => void;
    }
  | { type: "separator"; id: string }
  | { type: "label"; id: string; label: string };

export interface CraftContextMenuState {
  isOpen: boolean;
  x: number;
  y: number;
  items: CraftContextMenuItem[];
  openId: number;
}

const CLOSED_STATE: CraftContextMenuState = {
  isOpen: false,
  x: 0,
  y: 0,
  items: [],
  openId: 0,
};

let currentState: CraftContextMenuState = CLOSED_STATE;
let openSequence = 0;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): CraftContextMenuState {
  return currentState;
}

export function openCraftContextMenu(
  event: ReactMouseEvent | MouseEvent,
  items: CraftContextMenuItem[]
): void {
  event.preventDefault();
  event.stopPropagation();

  if (items.length === 0) {
    closeCraftContextMenu();
    return;
  }

  openSequence += 1;
  currentState = {
    isOpen: true,
    x: event.clientX,
    y: event.clientY,
    items,
    openId: openSequence,
  };
  notifyListeners();
}

export function closeCraftContextMenu(): void {
  if (!currentState.isOpen) return;
  currentState = {
    isOpen: false,
    x: currentState.x,
    y: currentState.y,
    items: [],
    openId: currentState.openId,
  };
  notifyListeners();
}

export function useContextMenuState(): CraftContextMenuState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
