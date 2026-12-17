import { useEffect, useRef } from "react";
import { useStudio } from "./context/StudioContext";
import { BatchWorkspaceView } from "./components/batch/BatchWorkspaceView";
import { EnvironmentView } from "./components/environment/EnvironmentView";
import { ExplainerCreateModal } from "./components/explainer/ExplainerCreateModal";
import { ExplainerSeriesModal } from "./components/explainer/ExplainerSeriesModal";
import { ExplainerView } from "./components/explainer/ExplainerView";
import { CommandPalette } from "./components/layout/CommandPalette";
import { GlobalTasksDrawer } from "./components/layout/GlobalTasksDrawer";
import { LightboxModal } from "./components/layout/LightboxModal";
import { LogsDrawer } from "./components/layout/LogsDrawer";
import { ShortcutsModal } from "./components/layout/ShortcutsModal";
import { Sidebar } from "./components/layout/Sidebar";
import { TasksCenterView } from "./components/layout/TasksCenterView";
import { Topbar } from "./components/layout/Topbar";
import { CoverageDrawer } from "./components/news/CoverageDrawer";
import { EditionDrawer } from "./components/news/EditionDrawer";
import { NewsWorkspaceView } from "./components/news/NewsWorkspaceView";
import { ProduceDrawer } from "./components/news/ProduceDrawer";
import { YouTubeDrawer } from "./components/news/YouTubeDrawer";
import { BilibiliPublishDrawer } from "./components/shared/BilibiliPublishDrawer";
import { NewsChannelModal } from "./components/shared/NewsChannelModal";
import { ConfirmDialog, ToastHost } from "./components/ui/Primitives";

export function App() {
  const {
    booting,
    view,
    toastMessage,
    confirmState,
    resolveConfirm,
  } = useStudio();

  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [view]);

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--canvas)] text-[var(--ink)] antialiased">
      <Sidebar />

      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <Topbar />

        <div
          ref={scrollRef}
          id="app-scroll-container"
          className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
        >
          <main className="mx-auto w-full max-w-[1440px] px-4 py-5 sm:px-6">
            {booting &&
            view !== "explainer" &&
            view !== "environment" &&
            view !== "tasks" &&
            view !== "batch" ? (
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="apple-card h-20 animate-pulse bg-[var(--surface-sub)]" />
                  <div className="apple-card h-20 animate-pulse bg-[var(--surface-sub)]" />
                  <div className="apple-card h-20 animate-pulse bg-[var(--surface-sub)]" />
                </div>
                <div className="apple-card h-[440px] animate-pulse bg-[var(--surface-sub)]" />
              </div>
            ) : (
              <>
                {(view === "film" || view === "edit" || view === "program") && (
                  <NewsWorkspaceView />
                )}
                {view === "explainer" && <ExplainerView />}
                {view === "batch" && <BatchWorkspaceView />}
                {view === "tasks" && <TasksCenterView />}
                {view === "environment" && <EnvironmentView />}
              </>
            )}
          </main>
        </div>
      </div>

      {/* Global Shell Overlays */}
      <GlobalTasksDrawer />
      <LogsDrawer />
      <CommandPalette />
      <ShortcutsModal />
      <LightboxModal />

      {/* Workspace Drawers & Modals */}
      <EditionDrawer />
      <ProduceDrawer />
      <CoverageDrawer />
      <NewsChannelModal />
      <YouTubeDrawer />

      {/* Explainer Modals */}
      <ExplainerCreateModal />
      <ExplainerSeriesModal />

      {/* Unified Bilibili Publish Drawer (shared between News & Explainer) */}
      <BilibiliPublishDrawer mode="news" />
      <BilibiliPublishDrawer mode="explainer" />

      {/* Confirm & Toast */}
      <ConfirmDialog state={confirmState} onResolve={resolveConfirm} />
      <ToastHost message={toastMessage} />
    </div>
  );
}
export default App;
