import * as Dialog from "@radix-ui/react-dialog";
import { motion } from "framer-motion";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { CRAFT_SPRING } from "@/lib/motion";
import { copyTextToClipboard } from "@/lib/persistence";
import { useAppStore } from "@/store/useAppStore";

export async function copyInstruction(prompt: string) {
  const ok = await copyTextToClipboard(prompt);
  useAppStore.getState().showToast(ok ? "Agent 指令已复制" : "复制失败");
}

export function VaultDialog({
  title,
  close,
  children,
  wide,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="vault-overlay" />
        <Dialog.Content asChild>
          <motion.section
            className={`vault-dialog select-none ${wide ? "vault-dialog-wide" : ""}`}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={CRAFT_SPRING}
          >
            <div className="vault-inline vault-spread">
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Close asChild>
                <button type="button" aria-label="关闭">
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>
            {children}
          </motion.section>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function splitTags(values: string) {
  return [...new Set(values.split(/[,，\n]/u).map((tag) => tag.trim()).filter(Boolean))];
}
