import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { TopBar } from "@/components/layout/TopBar";
import { CRAFT_SPRING } from "@/lib/motion";
import { useAppStore } from "@/store/useAppStore";
import { DocumentGridView } from "./DocumentGridView";
import { DocumentPageView } from "./DocumentPageView";

export function MainCanvas() {
  const viewMode = useAppStore((s) => s.viewMode);

  return (
    <main className="relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas-grid)] transition-colors duration-200">
      <TopBar />

      <LayoutGroup id="craft-hero-canvas">
        <div className="relative flex-1 overflow-hidden">
          <AnimatePresence mode="popLayout" initial={false}>
            {viewMode === "grid" ? (
              <motion.div
                key="canvas-grid-view"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={CRAFT_SPRING}
                className="h-full w-full"
              >
                <DocumentGridView />
              </motion.div>
            ) : (
              <motion.div
                key="canvas-document-view"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={CRAFT_SPRING}
                className="h-full w-full"
              >
                <DocumentPageView />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </LayoutGroup>
    </main>
  );
}
