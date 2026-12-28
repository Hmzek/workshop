import type { InstallConfirmOptions, InstallInstance, InstallIntent, InstallPreview } from "@workshop/contracts";
import type { ConflictProjectRequirements } from "@workshop/domain";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  api,
  formatUserErrorDetail,
  getSessionGeneration,
  type MeResponse,
  type ProjectDetail,
  type ProjectSummary,
  subscribeSessionChange,
} from "../../api";
import type { ToastInput } from "../../components/ui/toast";
import {
  type InstallBridge,
  type InstallCompletion,
  InstallNotStartedError,
  UncertainInstallError,
} from "../../lib/install-bridge";
import { writeCachedAuthorTokenEstimate } from "./authorTokenEstimateCache";
import {
  type BatchInstallTarget,
  type BatchOperationSummary,
  type BatchOptions,
  type BatchUpdateOptions,
  installJobs,
  runBatchQueue,
} from "./batchQueue";
import { updateBatchItem } from "./batchUpdate";
import { formatConflictCompletionToast } from "./conflictSelection";
import type { InstalledItem } from "./installedStats";
import { confirmInstallPreview } from "./installReview";
import { downloadRelease } from "./releaseFiles";

// After confirmation the host may have written even if a context probe
// fails. Only the original session can see the pending or delivered result.
type Confirmation =
  | { state: "pending" }
  | { state: "confirmed"; result: InstallCompletion }
  | { state: "uncertain"; error: UncertainInstallError };

type HostMutationOptions = {
  instances: InstallInstance[] | undefined;
  getInstallBlock: () => string | null;
  getClientAuth: () => { version: string; channel: "stable" | "staging" | "compatibility"; buildToken: string } | null;
  bridge: InstallBridge | null;
  me: MeResponse["user"] | null;
  login: () => void;
  setError: (message: string | null, detail?: string | null) => void;
  pushToast: (input: ToastInput) => void;
  dismissToastByKey: (dedupeKey: string) => void;
  requestHostContext: (type?: "cw:ready" | "cw:request-context") => void;
  onCompleted: (result: InstallCompletion) => void;
};

const COMPLETION_TOAST_KEY = "host-install-completion";

const completionNotices: Record<InstallIntent["action"], string> = {
  install: "安装完成。",
  update: "更新完成。",
  uninstall: "卸载完成。",
  migrate: "迁移完成。",
};

async function fetchProjectFiles(
  project: ProjectSummary,
  clientAuth: { version: string; channel: "stable" | "staging" | "compatibility"; buildToken: string },
) {
  if (!project.publishedVersionId) throw new Error("未找到所选版本，请刷新后重试。");
  const session = getSessionGeneration();
  const payload = await api.acquisitions(project.id, project.publishedVersionId, clientAuth);
  const files = await downloadRelease(project, payload, (url) => api.downloadFile(url, session));
  const authorTokenEstimate =
    payload.project.authorTokenEstimate === undefined
      ? (project.authorTokenEstimate ?? null)
      : payload.project.authorTokenEstimate;
  writeCachedAuthorTokenEstimate(payload.project.id, payload.project.version, authorTokenEstimate);
  return {
    project: {
      ...payload.project,
      entries: project.entries,
      regexKeys: payload.release.regexKeys,
      description: project.description ?? null,
      author: { id: project.author.id, name: project.author.name },
      versionLabel: project.versionLabel ?? null,
      authorTokenEstimate,
      ...(payload.project.conflicts?.length ? { conflicts: payload.project.conflicts } : {}),
    },
    files,
  };
}

function finishBatchNotice(host: HostMutationOptions, actionLabel: string, summary: BatchOperationSummary): void {
  const skippedPart = summary.skipped.length ? `，跳过 ${summary.skipped.length} 项` : "";
  const failedPart = summary.failed.length ? `，失败 ${summary.failed.length} 项` : "";
  host.pushToast({
    tone: summary.failed.length > 0 ? "warning" : "success",
    message: `${actionLabel}结束：成功 ${summary.succeeded.length} 项${skippedPart}${failedPart}。`,
  });
}

export function useHostMutations(host: HostMutationOptions) {
  const { instances, getInstallBlock, getClientAuth, bridge, me, login, setError, pushToast, dismissToastByKey } = host;
  const [installing, setInstalling] = useState(false);
  const hostMutationPending = useRef(false);
  const [installTarget, setInstallTarget] = useState<{
    title: string;
    intent: InstallIntent;
    source: InstallInstance | null;
    session: number;
    confirmation?: Confirmation;
    requirements?: ConflictProjectRequirements | null;
  } | null>(null);
  const [instanceChoice, setInstanceChoice] = useState<{
    project: ProjectSummary;
    action: "update" | "uninstall";
  } | null>(null);

  // Queued work belongs to this connection. Read its latest committed session after each await.
  const latest = useRef<(HostMutationOptions & { target: typeof installTarget }) | null>(null);
  useLayoutEffect(() => {
    latest.current = { ...host, target: installTarget };
    return () => {
      latest.current = null;
    };
  }, [host, installTarget]);

  useEffect(() => {
    const clearDialogs = () => {
      setInstallTarget(null);
      setInstanceChoice(null);
    };
    if (!me) clearDialogs();
    return subscribeSessionChange(clearDialogs);
  }, [me]);

  function captureOperation(userId: string, activeBridge: InstallBridge | null) {
    const session = getSessionGeneration();
    return () =>
      session === getSessionGeneration() && latest.current?.me?.id === userId && latest.current.bridge === activeBridge;
  }

  function setBusy(busy: boolean) {
    hostMutationPending.current = busy;
    setInstalling(busy);
  }

  function ensureBatchLogin(): boolean {
    const current = latest.current;
    if (current?.me) return true;
    current?.login();
    return false;
  }

  function loadBatchProject(project: ProjectSummary) {
    const current = latest.current;
    const clientAuth = current?.getClientAuth();
    if (!clientAuth)
      throw new Error(current?.getInstallBlock() ?? "未能通过官方客户端脚本校验，请从酒馆内重新打开工坊。");
    return fetchProjectFiles(project, clientAuth);
  }

  async function runBatch(
    actionLabel: string,
    options: BatchOptions,
    jobs: (bridge: InstallBridge, isCancelled: () => boolean) => Parameters<typeof runBatchQueue>[0],
  ): Promise<BatchOperationSummary> {
    const current = latest.current;
    if (!current) throw new Error(`未连接到 SillyTavern 酒馆，无法执行${actionLabel}。`);
    if (hostMutationPending.current || current.target) throw new Error("当前已有安装或更新任务在进行中，请稍候。");
    const blocked = current.getInstallBlock();
    const { bridge, me } = current;
    if (blocked || !bridge) throw new Error(blocked ?? "没有可信的 SillyTavern 连接，请从酒馆内重新打开。");
    if (!me) {
      current.login();
      throw new Error(`请先登录后再执行${actionLabel}。`);
    }
    const isCurrent = captureOperation(me.id, bridge);
    const isCancelled = () => Boolean(options.signal?.aborted) || !isCurrent();
    setBusy(true);
    try {
      current.setError(null);
      const summary = await runBatchQueue(jobs(bridge, isCancelled), {
        isCancelled,
        getInstallBlock: () => latest.current?.getInstallBlock() ?? null,
        onCompleted: (result) => {
          if (latest.current?.bridge === bridge) latest.current.onCompleted(result);
        },
        onProgress: options.onProgress,
      });
      // A partial result has its own receipt, not a success toast.
      if (!summary.uncertain && summary.succeeded.length && latest.current?.bridge === bridge) {
        latest.current.requestHostContext("cw:request-context");
        if (isCurrent()) finishBatchNotice(latest.current, actionLabel, summary);
      }
      return summary;
    } finally {
      setBusy(false);
    }
  }

  function runBatchUpdate(
    items: InstalledItem[],
    options: BatchUpdateOptions,
    receiptTitle: (title: string, name: string | null) => string,
  ) {
    const allowBaselineUnknown = options.allowBaselineUnknown === true;
    const allowLocalChanged = options.allowLocalChanged === true;
    return runBatch("批量更新", options, (bridge, isCancelled) =>
      items.map(({ instance, project }) => ({
        id: instance.instanceId,
        title: project ? receiptTitle(project.title, instance.location.worldbook) : "未知工坊项目",
        run: async () =>
          project
            ? updateBatchItem(instance, () => loadBatchProject(project), bridge, isCancelled, {
                allowBaselineUnknown,
                allowLocalChanged,
              })
            : { status: "skipped" as const, detail: "缺少项目信息，已跳过。" },
      })),
    );
  }

  function runBatchInstall(projects: ProjectSummary[], options: BatchInstallTarget & BatchOptions) {
    return runBatch("批量安装", options, (bridge, isCancelled) =>
      installJobs(
        projects.map((project) => ({
          id: project.id,
          title: project.title,
          load: () => loadBatchProject(project),
        })),
        options,
        bridge,
        isCancelled,
      ),
    );
  }

  function operationUser(): MeResponse["user"] | null {
    if (hostMutationPending.current || installTarget) return null;
    const blocked = getInstallBlock();
    if (blocked || !bridge) {
      setError(blocked ?? "没有可信的 SillyTavern 连接，请从酒馆内重新打开。");
      return null;
    }
    if (!me) {
      login();
      return null;
    }
    // Retire only the previous success toast before the next dialog opens.
    // Otherwise it can intercept Cancel on a phone. Keep warnings and errors.
    dismissToastByKey(COMPLETION_TOAST_KEY);
    return me;
  }
  async function prepareInstall(project: ProjectSummary, source: InstallInstance | null): Promise<void> {
    const user = operationUser();
    if (!user) return;
    const isCurrent = captureOperation(user.id, bridge);
    setBusy(true);
    try {
      setError(null);
      const clientAuth = getClientAuth();
      if (!clientAuth) {
        setError(getInstallBlock() ?? "未能通过官方客户端脚本校验，请从酒馆内重新打开工坊。");
        return;
      }
      const { project: projectMeta, files } = await fetchProjectFiles(project, clientAuth);
      if (!isCurrent()) return;
      const blocked = getInstallBlock();
      if (blocked) {
        setError(blocked);
        return;
      }
      const maybeDetail = project as ProjectSummary & Partial<Pick<ProjectDetail, "requirements">>;
      setInstanceChoice(null);
      setInstallTarget({
        title: project.title,
        source,
        session: getSessionGeneration(),
        intent: {
          action: source ? "update" : "install",
          instanceId: source?.instanceId,
          project: projectMeta,
          files,
        },
        ...(maybeDetail.requirements !== undefined ? { requirements: maybeDetail.requirements } : {}),
      });
    } catch (reason) {
      if (isCurrent()) {
        const formatted = formatUserErrorDetail(reason);
        setError(formatted.message, formatted.detail);
      }
    } finally {
      setBusy(false);
    }
  }
  function install(project: ProjectSummary): void {
    void prepareInstall(project, null);
  }
  function chooseCopy(project: ProjectSummary, action: "update" | "uninstall"): void {
    if (!operationUser()) return;
    const copies = instances?.filter((item) => item.projectId === project.id) ?? [];
    if (!copies.length) {
      setError("没有找到已安装的副本，请在「已安装」重新扫描。");
      return;
    }
    if (copies.length > 1) setInstanceChoice({ project, action });
    else if (action === "update") void prepareInstall(project, copies[0]!);
    else instanceOperation({ project, instance: copies[0]!, failed: false }, action);
  }
  function instanceOperation(item: InstalledItem, action: "uninstall" | "migrate"): void {
    if (!operationUser()) return;
    setInstanceChoice(null);
    setInstallTarget({
      title: item.project?.title ?? "本地已装项目",
      source: item.instance,
      session: getSessionGeneration(),
      intent: { action, instanceId: item.instance.instanceId },
    });
  }
  // A confirmed host write belongs to the connection even if the initiating
  // dialog closes during a session change. Only that dialog owns its toast.
  async function confirmInstall(preview: InstallPreview, options?: InstallConfirmOptions): Promise<void> {
    if (
      !bridge ||
      !me ||
      installTarget?.session !== getSessionGeneration() ||
      latest.current?.bridge !== bridge ||
      latest.current.target !== installTarget ||
      installTarget.confirmation
    ) {
      throw new InstallNotStartedError("登录或连接状态已变化，请重新预览。");
    }
    if (hostMutationPending.current) throw new InstallNotStartedError("当前已有安装或更新任务在进行中，请稍候。");
    const pending = { ...installTarget, confirmation: { state: "pending" as const } };
    const settle = (confirmation?: Confirmation) => {
      if (pending.session !== getSessionGeneration() || latest.current?.bridge !== bridge) return;
      setInstallTarget((current) => (current === pending ? { ...current, confirmation } : current));
    };
    setInstallTarget(pending);
    setBusy(true);
    try {
      const result = await confirmInstallPreview(bridge, preview, options);
      settle({ state: "confirmed", result });
      if (latest.current?.bridge === bridge) {
        latest.current.onCompleted(result);
        latest.current.requestHostContext("cw:request-context");
      }
    } catch (error) {
      if (error instanceof UncertainInstallError) {
        settle({ state: "uncertain", error });
        return;
      }
      settle();
      throw error;
    } finally {
      setBusy(false);
    }
  }

  function finishInstall(result: InstallCompletion, reminder = ""): void {
    if (
      installTarget?.confirmation?.state !== "confirmed" ||
      installTarget.confirmation.result !== result ||
      installTarget.session !== getSessionGeneration()
    )
      return;
    setInstallTarget(null);
    const toast = formatConflictCompletionToast(completionNotices[result.action], result.conflictReport);
    pushToast({
      tone: toast.tone,
      message: toast.message + reminder,
      dedupeKey: COMPLETION_TOAST_KEY,
    });
  }
  return {
    installing,
    batchActions: { ensureBatchLogin, runBatchInstall, runBatchUpdate },
    installTarget,
    setInstallTarget,
    instanceChoice,
    setInstanceChoice,
    prepareInstall,
    install,
    requestUpdate: (project: ProjectSummary) => chooseCopy(project, "update"),
    requestUninstall: (project: ProjectSummary) => chooseCopy(project, "uninstall"),
    instanceOperation,
    confirmInstall,
    finishInstall,
  };
}
