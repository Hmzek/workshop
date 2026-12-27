import type { InstallUnmanagedGroup } from "@workshop/contracts";
import { useCallback, useMemo, useRef, useState } from "react";
import type { ProjectSummary } from "../../api";
import { displayWorldbookName } from "../../lib/worldbookNames";
import type {
  RegexInitialFilter,
  WorldbookInitialProjectFilter,
  WorldbookManagerTabId,
} from "../worldbook-manager/WorldbookManager";
import type { BatchInstallOptions, BatchUpdateOptions } from "./batchQueue";
import type { InstalledItem } from "./installedStats";
import type { HostContext, useHostConnection } from "./useHostConnection";
import { useInstalledProjects } from "./useInstalledProjects";
import { buildWorldbookGroups } from "./worldbookTarget";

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
  const [command, setCommand] = useState<InstalledWorkspaceCommand | null>(null);
  const sequence = useRef(0);
  const onClearCommand = useCallback(() => setCommand(null), []);

  function openTab(
    tab: InstalledWorkspaceTab,
    filters?: {
      projectFilter?: Omit<WorldbookInitialProjectFilter, "nonce">;
      regexFilter?: Omit<RegexInitialFilter, "nonce">;
    },
  ) {
    void setView("installed").then((moved) => {
      if (!moved) return;
      if (tab === "mods") {
        setInstallTarget(null);
        prepareInstallInspection();
      }
      const nonce = ++sequence.current;
      setCommand({
        tab,
        ...(filters?.projectFilter ? { projectFilter: { ...filters.projectFilter, nonce } } : {}),
        ...(filters?.regexFilter ? { regexFilter: { ...filters.regexFilter, nonce } } : {}),
        nonce,
      });
    });
  }

  return {
    command,
    onClearCommand,
    inspectInstall: () => openTab("mods"),
    openWorldbookManager: () => openTab("worldbooks"),
    openWorldbookEntriesForItem({ instance, project }: InstalledItem) {
      openTab("worldbooks", {
        projectFilter: {
          projectId: instance.projectId,
          projectTitle: project?.title,
          worldbook: instance.location.worldbook,
        },
      });
    },
    openUnmanagedGroup(group: InstallUnmanagedGroup) {
      const search = group.groupName ?? "";
      if (group.kind === "worldbook") {
        openTab("worldbooks", {
          projectFilter: { worldbook: group.location.worldbook, origin: "workshop", search },
        });
      } else {
        openTab("regexes", { regexFilter: { search, workshopOnly: true } });
      }
    },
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

function formatInstalledWorldbook(context: HostContext | null, projectId: string): string | null {
  return (
    context?.installationScan?.instances
      .filter((instance) => instance.projectId === projectId)
      .map(
        (instance) =>
          displayWorldbookName(instance.location.worldbook) ||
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
  const commands = useInstalledWorkspaceCommands({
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
    characterName: context?.characterName ?? null,
    installBlock,
    onInspect: commands.inspectInstall,
  };
  const batchCharacter = context?.characterName ? (context.characterAvatar ?? null) : null;
  const changingCharacter =
    scan && context?.characterAvatar !== undefined && context.characterAvatar !== scan.scope.character;
  const installedAvailable = embedded || Boolean(context?.connected);
  const confirmation = installTarget?.confirmation;
  const mutating = host.installing || installTarget !== null || host.scanWritePending;
  const { runBatchInstall, runBatchUpdate, ensureBatchLogin } = host.batchActions;
  return {
    installedAvailable,
    installedUpdateCount,
    installedWorldbook: (id: string) => formatInstalledWorldbook(context, id),
    projectActions: {
      installationState: host.installationState,
      installing: mutating,
      onInstall: host.install,
      onUpdate: host.requestUpdate,
      onUninstall: host.requestUninstall,
    },
    subscriptions: {
      bookGroups,
      ...selection,
      batchCharacter,
      installBlock: installBlock ?? (changingCharacter ? "角色卡已变化，请等待酒馆同步或重新打开工坊。" : null),
      installedAvailable,
      installing: mutating,
      onBatchInstall: (projects: ProjectSummary[], options: BatchInstallOptions) =>
        runBatchInstall(projects, {
          ...options,
          targetCharacter: batchCharacter,
        }),
    },
    workspace: {
      available: installedAvailable,
      command: commands.command,
      onClearCommand: commands.onClearCommand,
      manager: {
        context,
        bridge: host.worldbookBridge,
        supported: worldbookManagerSupported,
        installedItems,
        onReconnect: host.requestHostContext,
        onHostMutated: host.markHostMutated,
      },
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
        onOpenWorldbookEntries: worldbookManagerSupported ? commands.openWorldbookEntriesForItem : undefined,
        onOpenUnmanagedGroup: worldbookManagerSupported ? commands.openUnmanagedGroup : undefined,
        onUpdate: (item: InstalledItem) => {
          if (item.project) void host.prepareInstall(item.project, item.instance);
        },
        onUninstall: (item: InstalledItem) => host.instanceOperation(item, "uninstall"),
        onMigrate: (item: InstalledItem) => host.instanceOperation(item, "migrate"),
        onBeforeBatchUpdate: ensureBatchLogin,
        onBatchUpdate: (items: InstalledItem[], options: BatchUpdateOptions) =>
          runBatchUpdate(items, options, bookGroups.receiptTitle),
      },
    },
    dialogs: {
      install:
        installTarget && bridge
          ? {
              bookGroups,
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
              onOpenWorldbookManager: worldbookManagerSupported ? commands.openWorldbookManager : undefined,
              onClose: () => host.setInstallTarget(null),
            }
          : null,
      choice: {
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
