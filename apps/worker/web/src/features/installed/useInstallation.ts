import type { InstallUnmanagedGroup } from "@workshop/contracts";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ProjectSummary } from "../../api";
import type {
  RegexInitialFilter,
  WorldbookInitialProjectFilter,
  WorldbookManagerTabId,
} from "../worldbook-manager/WorldbookManager";
import type { BatchInstallOptions, BatchUpdateOptions } from "./batchQueue";
import type { InstalledItem } from "./installedStats";
import type { HostContext, useHostConnection } from "./useHostConnection";
import { useInstalledProjects } from "./useInstalledProjects";
import { buildWorldbookGroups, type DisplayBook } from "./worldbookTarget";

export type InstalledWorkspaceTab = "mods" | WorldbookManagerTabId;

export interface InstalledWorkspaceCommand {
  tab: InstalledWorkspaceTab;
  projectFilter?: WorldbookInitialProjectFilter;
  regexFilter?: RegexInitialFilter;
  nonce: number;
}

function useInstalledWorkspaceCommands({
  setView,
  setInstallTarget,
  prepareInstallInspection,
}: {
  setView: (view: "installed") => Promise<boolean>;
  setInstallTarget: (target: null) => void;
  prepareInstallInspection: () => void;
}) {
  const [installedCommand, setInstalledCommand] = useState<InstalledWorkspaceCommand | null>(null);
  const installedCommandNonceRef = useRef(0);
  const issueInstalledCommand = useCallback(
    (
      tab: InstalledWorkspaceTab,
      filters?: {
        projectFilter?: Omit<WorldbookInitialProjectFilter, "nonce">;
        regexFilter?: Omit<RegexInitialFilter, "nonce">;
      },
    ) => {
      installedCommandNonceRef.current += 1;
      const nonce = installedCommandNonceRef.current;
      setInstalledCommand({
        tab,
        ...(filters?.projectFilter ? { projectFilter: { ...filters.projectFilter, nonce } } : {}),
        ...(filters?.regexFilter ? { regexFilter: { ...filters.regexFilter, nonce } } : {}),
        nonce,
      });
    },
    [],
  );
  const clearInstalledCommand = useCallback(() => {
    setInstalledCommand(null);
  }, []);
  const inspectInstall = () => {
    void setView("installed").then((moved) => {
      if (!moved) return;
      setInstallTarget(null);
      prepareInstallInspection();
      issueInstalledCommand("mods");
    });
  };
  const openWorldbookManager = useCallback(() => {
    void setView("installed").then((moved) => {
      if (!moved) return;
      issueInstalledCommand("worldbooks");
    });
  }, [issueInstalledCommand, setView]);
  const openWorldbookEntriesForItem = useCallback(
    (item: {
      instance: { projectId: string; location: { worldbook: string | null } };
      project?: { title?: string } | null;
    }) => {
      void setView("installed").then((moved) => {
        if (!moved) return;
        issueInstalledCommand("worldbooks", {
          projectFilter: {
            projectId: item.instance.projectId,
            projectTitle: item.project?.title,
            worldbook: item.instance.location.worldbook,
          },
        });
      });
    },
    [issueInstalledCommand, setView],
  );
  const openUnmanagedGroup = useCallback(
    (group: InstallUnmanagedGroup) => {
      void setView("installed").then((moved) => {
        if (!moved) return;
        if (group.kind === "worldbook") {
          issueInstalledCommand("worldbooks", {
            projectFilter: {
              worldbook: group.location.worldbook,
              origin: "workshop",
              search: group.groupName ?? "",
            },
          });
        } else {
          issueInstalledCommand("regexes", {
            regexFilter: {
              search: group.groupName ?? "",
              workshopOnly: true,
            },
          });
        }
      });
    },
    [issueInstalledCommand, setView],
  );
  return {
    installedCommand,
    clearInstalledCommand,
    inspectInstall,
    openWorldbookManager,
    openWorldbookEntriesForItem,
    openUnmanagedGroup,
  };
}

function formatHostContextError(rawError: string | undefined): { message: string | null; detail: string | null } {
  if (!rawError) return { message: null, detail: null };
  if (/[\u4e00-\u9fff]/.test(rawError)) return { message: rawError, detail: null };
  return {
    message: "无法连接 SillyTavern，请确认酒馆内的工坊脚本正在运行并重新打开工坊。",
    detail: rawError,
  };
}

function formatInstalledWorldbook(
  context: HostContext | null,
  projectId: string,
  displayBook: DisplayBook,
): string | null {
  return (
    context?.installationScan?.instances
      .filter((instance) => instance.projectId === projectId)
      .map(
        (instance) =>
          displayBook(instance.location.worldbook) ||
          (instance.location.character ? `角色卡「${instance.location.character}」` : "当前角色卡"),
      )
      .join("、") || null
  );
}

// The shell owns navigation and the connection. Each surface gets only its own
// commands. In particular, the subscription list cannot choose a host character.
export function useInstallation({
  host,
  embedded,
  visible,
  setView,
}: {
  host: ReturnType<typeof useHostConnection>;
  embedded: boolean;
  visible: boolean;
  setView: (view: "installed") => Promise<boolean>;
}) {
  const { context, installBlock, installTarget, bridge, worldbookManagerSupported } = host;
  const { installedItems, installedUpdateCount, installedLoading, installedPending, reloadInstalledProjects } =
    useInstalledProjects(context, visible);
  const {
    installedCommand,
    clearInstalledCommand,
    inspectInstall,
    openWorldbookManager,
    openWorldbookEntriesForItem,
    openUnmanagedGroup,
  } = useInstalledWorkspaceCommands({
    setView,
    setInstallTarget: host.setInstallTarget,
    prepareInstallInspection: host.prepareInstallInspection,
  });
  const projectTitleMap = useMemo(() => {
    const titles = new Map<string, string>();
    for (const item of installedItems) {
      if (item.project?.title) titles.set(item.instance.projectId, item.project.title);
    }
    return titles;
  }, [installedItems]);
  const hostError = formatHostContextError(context?.error);
  const scan = context?.installationScan ?? null;
  const worldbooks = context?.worldbooks;
  const bookGroups = useMemo(
    () => buildWorldbookGroups(worldbooks, scan?.scope.worldbooks),
    [worldbooks, scan?.scope.worldbooks],
  );
  const selection = {
    bookGroups,
    characterName: context?.characterName ?? null,
    installBlock,
    onInspect: inspectInstall,
  };
  const batchCharacter = context?.characterName ? (context.characterAvatar ?? null) : null;
  const changingCharacter =
    scan && context?.characterAvatar !== undefined && context.characterAvatar !== scan.scope.character;
  const installedAvailable = embedded || Boolean(context?.connected);
  const confirmation = installTarget?.confirmation;
  const installing = host.installing || installTarget !== null;
  const mutating = installing || host.converting || host.repairing;
  const onHostMutated = host.markHostMutated;
  const { runBatchInstall, runBatchUpdate, ensureBatchLogin } = host.batchActions;
  return {
    installedAvailable,
    installedUpdateCount,
    installedWorldbook: (id: string) => formatInstalledWorldbook(context, id, bookGroups.displayBook),
    projectActions: {
      installationState: host.installationState,
      installing,
      onInstall: host.install,
      onUpdate: host.requestUpdate,
      onUninstall: host.requestUninstall,
    },
    subscriptions: {
      ...selection,
      batchCharacter,
      installBlock: installBlock ?? (changingCharacter ? "角色卡已变化，请等待酒馆同步或重新打开工坊。" : null),
      installedAvailable,
      installing: mutating,
      onBatchInstall: (projects: ProjectSummary[], options: BatchInstallOptions) =>
        runBatchInstall(projects, {
          ...options,
          targetCharacter: batchCharacter,
          bookLabels: bookGroups.labelsFor(options.targetWorldbook),
        }),
    },
    workspace: {
      available: installedAvailable,
      command: installedCommand,
      onClearCommand: clearInstalledCommand,
      context,
      worldbookBridge: host.worldbookBridge,
      onReconnect: host.requestHostContext,
      worldbookManagerSupported,
      onHostMutated,
      panel: {
        worldbooks,
        ...selection,
        items: installedItems,
        scan,
        error: hostError.message,
        errorDetail: hostError.detail,
        loading: installedLoading || installedPending || (embedded && context === null),
        scanning: host.scanning,
        converting: host.converting,
        conversionReceipt: host.conversionReceipt,
        onConvertLegacy: host.convertLegacy,
        repairing: host.repairing,
        repairReceipt: host.repairReceipt,
        onRepairAmbiguous: host.repairAmbiguous,
        mutating,
        onScan: host.rescanInstalls,
        onRetry: () => {
          reloadInstalledProjects();
          if (scan) void host.rescanInstalls(scan.scope.worldbooks);
        },
        onOpenWorldbookEntries: worldbookManagerSupported ? openWorldbookEntriesForItem : undefined,
        onOpenUnmanagedGroup: worldbookManagerSupported ? openUnmanagedGroup : undefined,
        onUpdate: (item: InstalledItem) => {
          if (item.project) void host.prepareInstall(item.project, item.instance);
        },
        onUninstall: (item: InstalledItem) => host.instanceOperation(item, "uninstall"),
        onMigrate: (item: InstalledItem) => host.instanceOperation(item, "migrate"),
        onBeforeBatchUpdate: ensureBatchLogin,
        onBatchUpdate: (items: InstalledItem[], options: BatchUpdateOptions) =>
          runBatchUpdate(items, { ...options, bookLabels: bookGroups }),
      },
    },
    dialogs: {
      install:
        installTarget && bridge
          ? {
              ...selection,
              projectTitle: installTarget.title,
              intent: installTarget.intent,
              completed: confirmation?.state === "confirmed" ? confirmation.result : undefined,
              uncertain: confirmation?.state === "uncertain" ? confirmation.error : undefined,
              source: installTarget.source,
              scan,
              bridge,
              projectRequirements: installTarget.requirements,
              projectTitleMap,
              onConfirm: host.confirmInstall,
              onFinish: host.finishInstall,
              onOpenWorldbookManager: worldbookManagerSupported ? openWorldbookManager : undefined,
              onClose: () => host.setInstallTarget(null),
            }
          : null,
      choice: {
        displayBook: bookGroups.displayBook,
        instanceChoice: host.instanceChoice,
        setInstanceChoice: host.setInstanceChoice,
        installing: host.installing,
        installBlock,
        prepareInstall: host.prepareInstall,
        instanceOperation: host.instanceOperation,
        installedItems,
      },
    },
  };
}
