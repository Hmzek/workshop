import { BookOpen, Layers, Regex } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { lazy, useCallback, useEffect, useId, useRef, useState } from "react";
import type { ProjectSummary } from "../../api";
import { handleTabListKeyDown, TabButton } from "../../components/ui/tabs";
import type { RegexInitialFilter, WorldbookInitialProjectFilter } from "../worldbook-manager/WorldbookManager";
import { ManualContentWorkspace } from "./ManualContent";
import type { InstalledWorkspaceCommand, InstalledWorkspaceTab, useInstallation } from "./useInstallation";

const Installed = lazy(() => import("./Installed").then((module) => ({ default: module.Installed })));
const WorldbookManager = lazy(() =>
  import("../worldbook-manager/WorldbookManager").then((module) => ({ default: module.WorldbookManager })),
);

const INSTALLED_SUB_TABS: ReadonlyArray<{ id: InstalledWorkspaceTab; label: string }> = [
  { id: "mods", label: "工坊模组" },
  { id: "worldbooks", label: "世界书条目" },
  { id: "regexes", label: "角色正则" },
];

const NOOP = () => undefined;

function resolveInitialInstalledSubTab(command: InstalledWorkspaceCommand | null): InstalledWorkspaceTab {
  if (command) return command.tab;
  if (import.meta.env.DEV) {
    const params = new URLSearchParams(location.search);
    const debugTab = params.get("debug-tab");
    if (debugTab === "worldbooks" || debugTab === "regexes") return debugTab;
    if (params.get("debug-view") === "worldbook") return "worldbooks";
  }
  return "mods";
}

export function InstalledWorkspace({
  state: {
    command,
    onClearCommand,
    context,
    worldbookBridge,
    worldbookManagerSupported,
    onReconnect,
    onHostMutated,
    panel,
  },
  onDirtyChange,
  DeferredWrapper,
  onOpenProject,
  onSearchWorkshop,
  onReinstall,
  isMobile,
}: {
  state: ReturnType<typeof useInstallation>["workspace"];
  onDirtyChange: (dirty: boolean) => void;
  DeferredWrapper: ComponentType<{ title: string; children: ReactNode }>;
  onOpenProject: (project: ProjectSummary) => void;
  onSearchWorkshop: (query: string) => void;
  onReinstall: () => void;
  isMobile: boolean;
}) {
  const installedItems = panel.items;
  const [activeTab, setActiveTab] = useState<InstalledWorkspaceTab>(() => resolveInitialInstalledSubTab(command));
  const [hasVisitedWorldbooks, setHasVisitedWorldbooks] = useState(
    () => resolveInitialInstalledSubTab(command) === "worldbooks",
  );
  const [hasVisitedRegexes, setHasVisitedRegexes] = useState(
    () => resolveInitialInstalledSubTab(command) === "regexes",
  );
  const [pendingProjectFilter, setPendingProjectFilter] = useState<WorldbookInitialProjectFilter | null>(
    () => command?.projectFilter ?? null,
  );
  const [pendingRegexFilter, setPendingRegexFilter] = useState<RegexInitialFilter | null>(
    () => command?.regexFilter ?? null,
  );
  const [worldbookDirty, setWorldbookDirty] = useState(false);
  const [regexDirty, setRegexDirty] = useState(false);
  const consumedNonceRef = useRef<number | null>(null);
  const tabIdPrefix = useId();

  const selectTab = useCallback((next: InstalledWorkspaceTab) => {
    setActiveTab(next);
    if (next === "worldbooks") {
      setHasVisitedWorldbooks(true);
      setPendingRegexFilter(null);
    } else {
      setPendingProjectFilter(null);
      if (next === "regexes") {
        setHasVisitedRegexes(true);
      } else {
        setPendingRegexFilter(null);
      }
    }
  }, []);

  useEffect(() => {
    if (!command || command.nonce === consumedNonceRef.current) return;
    consumedNonceRef.current = command.nonce;
    setActiveTab(command.tab);
    if (command.tab === "worldbooks") {
      setHasVisitedWorldbooks(true);
      setPendingProjectFilter(command.projectFilter ?? null);
      setPendingRegexFilter(null);
    } else if (command.tab === "regexes") {
      setHasVisitedRegexes(true);
      setPendingRegexFilter(command.regexFilter ?? null);
      setPendingProjectFilter(null);
    } else {
      setPendingProjectFilter(null);
      setPendingRegexFilter(null);
    }
    onClearCommand();
  }, [command, onClearCommand]);

  useEffect(() => {
    onDirtyChange(worldbookDirty || regexDirty);
  }, [worldbookDirty, regexDirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const clearPendingProjectFilter = useCallback(() => {
    setPendingProjectFilter(null);
  }, []);

  const clearPendingRegexFilter = useCallback(() => {
    setPendingRegexFilter(null);
  }, []);

  const handleWorldbookDirtyChange = useCallback((dirty: boolean) => {
    setWorldbookDirty(dirty);
  }, []);

  const handleRegexDirtyChange = useCallback((dirty: boolean) => {
    setRegexDirty(dirty);
  }, []);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div
        role="tablist"
        aria-label="已安装与本地管理"
        className="flex flex-wrap items-center gap-2 border-b border-border pb-2.5"
      >
        {INSTALLED_SUB_TABS.map((tab) => {
          const Icon = tab.id === "mods" ? BookOpen : tab.id === "worldbooks" ? Layers : Regex;
          const dirty = tab.id === "worldbooks" ? worldbookDirty : tab.id === "regexes" ? regexDirty : false;
          return (
            <TabButton
              key={tab.id}
              id={`${tabIdPrefix}-${tab.id}`}
              panelId={`${tabIdPrefix}-panel-${tab.id}`}
              active={activeTab === tab.id}
              variant="pill"
              onClick={() => selectTab(tab.id)}
              onKeyDown={(event) =>
                handleTabListKeyDown(event, INSTALLED_SUB_TABS, activeTab, selectTab, "horizontal", tabIdPrefix)
              }
            >
              <Icon className="size-3.5" aria-hidden="true" />
              <span>{tab.label}</span>
              {dirty ? (
                <>
                  <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
                  <span className="sr-only">有未保存改动</span>
                </>
              ) : null}
            </TabButton>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`${tabIdPrefix}-panel-mods`}
        aria-labelledby={`${tabIdPrefix}-mods`}
        hidden={activeTab !== "mods"}
      >
        <DeferredWrapper title="已安装">
          <Installed
            {...panel}
            onOpen={(item) => {
              if (item.project) onOpenProject(item.project);
            }}
            onSearchWorkshop={onSearchWorkshop}
            onReinstall={onReinstall}
          />
          {import.meta.env.VITE_WORKSHOP_MANUAL_ASSOCIATION === "1" ? <ManualContentWorkspace /> : null}
        </DeferredWrapper>
      </div>

      <div
        role="tabpanel"
        id={`${tabIdPrefix}-panel-worldbooks`}
        aria-labelledby={`${tabIdPrefix}-worldbooks`}
        hidden={activeTab !== "worldbooks"}
      >
        {hasVisitedWorldbooks ? (
          <DeferredWrapper title="世界书条目管理">
            <WorldbookManager
              activeTab="worldbooks"
              context={context}
              bridge={worldbookBridge}
              supported={worldbookManagerSupported}
              onReconnect={onReconnect}
              installedItems={installedItems}
              initialProjectFilter={pendingProjectFilter}
              onClearInitialProjectFilter={clearPendingProjectFilter}
              isMobile={isMobile}
              onDirtyChange={handleWorldbookDirtyChange}
              onHostMutated={onHostMutated}
            />
          </DeferredWrapper>
        ) : null}
      </div>

      <div
        role="tabpanel"
        id={`${tabIdPrefix}-panel-regexes`}
        aria-labelledby={`${tabIdPrefix}-regexes`}
        hidden={activeTab !== "regexes"}
      >
        {hasVisitedRegexes ? (
          <DeferredWrapper title="角色正则管理">
            <WorldbookManager
              activeTab="regexes"
              context={context}
              bridge={worldbookBridge}
              supported={worldbookManagerSupported}
              onReconnect={onReconnect}
              installedItems={installedItems}
              initialProjectFilter={null}
              onClearInitialProjectFilter={NOOP}
              initialRegexFilter={pendingRegexFilter}
              onClearInitialRegexFilter={clearPendingRegexFilter}
              isMobile={isMobile}
              onDirtyChange={handleRegexDirtyChange}
              onHostMutated={onHostMutated}
            />
          </DeferredWrapper>
        ) : null}
      </div>
    </div>
  );
}
