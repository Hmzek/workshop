import type { InstallScan } from "@workshop/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, formatUserErrorDetail, type MeResponse, type UserFacingError } from "../../api";
import type { ToastInput } from "../../components/ui/toast";
import {
  createInstallBridge,
  type InstallBridge,
  type InstallCompletion,
  parseHostOrigin,
} from "../../lib/install-bridge";
import { reportWebDiagnostic } from "../../lib/web-diagnostics";
import { createWorldbookBridge, type WorldbookBridge } from "../../lib/worldbook-bridge";
import {
  createHostContextTracker,
  type HostContext,
  hostConnectionStatus,
  installBlockReason,
  isWorldbookManagerSupported,
  mergeInstallationScan,
} from "./hostConnectionStatus";
import { createInstallationStateLookup } from "./projectInstallState";
import { useHostMessages } from "./useHostMessages";
import { useHostMutations } from "./useHostMutations";

export type { HostContext } from "./hostConnectionStatus";

export type LegacyConversionReceipt = {
  converted: number;
  skipped: number;
  scope: Pick<InstallScan["scope"], "worldbooks" | "character">;
};

export type AmbiguousRepairReceipt = {
  repaired: number;
  skipped: number;
  scope: Pick<InstallScan["scope"], "worldbooks" | "character">;
};

const MISSING_HOST_ORIGIN_ERROR = "未能识别 SillyTavern 酒馆来源，请更新工坊脚本或检查反向代理 Referrer-Policy 设置。";
const HANDSHAKE_TIMEOUT_ERROR = "连接 SillyTavern 超时，请确认酒馆内的工坊脚本正在运行，并从酒馆重新打开工坊。";
const HOST_ORIGIN_STORAGE_KEY = "cw_embed_host_origin";

type Feedback = {
  setError: (message: string | null, detail?: string | null) => void;
  pushToast: (input: ToastInput) => void;
  dismissToastByKey: (dedupeKey: string) => void;
};

function readStoredHostOrigin(): string | null {
  try {
    return parseHostOrigin(sessionStorage.getItem(HOST_ORIGIN_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeStoredHostOrigin(origin: string): void {
  try {
    sessionStorage.setItem(HOST_ORIGIN_STORAGE_KEY, origin);
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

function resolveHostOrigin(): string | null {
  const fromQuery = parseHostOrigin(new URLSearchParams(location.search).get("hostOrigin"));
  if (fromQuery) {
    writeStoredHostOrigin(fromQuery);
    return fromQuery;
  }
  const fromReferrer = parseHostOrigin(document.referrer);
  const fromStorage = readStoredHostOrigin();
  if (fromReferrer && (fromReferrer !== location.origin || !fromStorage)) {
    writeStoredHostOrigin(fromReferrer);
    return fromReferrer;
  }
  return fromStorage ?? fromReferrer;
}

function extractClientAuth(current: HostContext | null) {
  if (!current?.connected || !current.clientVersion || !current.clientChannel || !current.clientBuildToken) {
    return null;
  }
  return {
    version: current.clientVersion,
    channel: current.clientChannel,
    buildToken: current.clientBuildToken,
  };
}

function useHostBridges(hostOrigin: string | null, getInstallBlock: () => string | null) {
  const [bridge, setBridge] = useState<InstallBridge | null>(null);
  const [worldbookBridge, setWorldbookBridge] = useState<WorldbookBridge | null>(null);
  useEffect(() => {
    if (!hostOrigin || window.parent === window) return;
    const connection = createInstallBridge({ origin: hostOrigin, source: window.parent, getInstallBlock });
    setBridge(connection);
    return () => {
      connection.dispose();
      setBridge(null);
    };
  }, [getInstallBlock, hostOrigin]);
  useEffect(() => {
    if (!hostOrigin || window.parent === window) return;
    const wbConnection = createWorldbookBridge({ origin: hostOrigin, source: window.parent });
    setWorldbookBridge(wbConnection);
    return () => {
      wbConnection.dispose();
      setWorldbookBridge(null);
    };
  }, [hostOrigin]);
  return { bridge, worldbookBridge };
}

function matchesCharacter(next: HostContext, previous: HostContext | null, avatar = previous?.characterAvatar) {
  return next.characterAvatar === undefined
    ? previous?.characterName === next.characterName
    : avatar === next.characterAvatar;
}

function useInstallationScans(bridge: InstallBridge | null, onScan: (scan: InstallScan) => void) {
  const [scanning, setScanning] = useState(false);
  // Host reads can span several books. A newer write or character must retire
  // the whole older read, including its error and its busy-state cleanup.
  const scanGeneration = useRef(0);
  const invalidateScan = useCallback(() => {
    scanGeneration.current += 1;
    setScanning(false);
  }, []);

  // Conversion and repair reserve their follow-up read before starting the write.
  function prepareScan(worldbooks?: string[]) {
    const generation = ++scanGeneration.current;
    return async (onError: (error: UserFacingError) => void) => {
      if (!bridge || generation !== scanGeneration.current) return;
      setScanning(true);
      try {
        const scan = await bridge.scan(worldbooks);
        if (generation === scanGeneration.current) onScan(scan);
      } catch (reason) {
        if (generation === scanGeneration.current) onError(formatUserErrorDetail(reason));
      } finally {
        if (generation === scanGeneration.current) setScanning(false);
      }
    };
  }
  return { scanning, invalidateScan, prepareScan };
}

type HostConnectionOptions = Feedback & {
  hasUnsavedChanges: () => boolean;
  embedded: boolean;
  me: MeResponse["user"] | null;
  login: () => void;
};
export function useHostConnection({
  embedded,
  me,
  login,
  setError,
  pushToast,
  dismissToastByKey,
  hasUnsavedChanges,
}: HostConnectionOptions) {
  const [hostOrigin] = useState(resolveHostOrigin);
  const [tracker] = useState(createHostContextTracker);
  const [context, setContext] = useState<HostContext | null>(() =>
    embedded && (window.parent === window || !hostOrigin)
      ? { connected: false, error: MISSING_HOST_ORIGIN_ERROR }
      : null,
  );
  const latestHostContext = useRef<HostContext | null>(context);
  latestHostContext.current = context;
  const getInstallBlock = useCallback(() => installBlockReason(latestHostContext.current, embedded), [embedded]);
  const getClientAuth = useCallback(() => extractClientAuth(latestHostContext.current), []);
  const [converting, setConverting] = useState(false);
  const [conversionReceipt, setConversionReceipt] = useState<LegacyConversionReceipt | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [repairReceipt, setRepairReceipt] = useState<AmbiguousRepairReceipt | null>(null);
  const { bridge, worldbookBridge } = useHostBridges(hostOrigin, getInstallBlock);
  const postToHost = useCallback(
    (payload: Record<string, unknown>): void => {
      if (window.parent === window || !hostOrigin) return;
      try {
        window.parent.postMessage(payload, hostOrigin);
      } catch (reason) {
        console.error("[命定创意工坊] 发送宿主消息失败", reason);
        reportWebDiagnostic("error", reason);
      }
    },
    [hostOrigin],
  );
  const requestHostContext = useCallback(
    (type: "cw:ready" | "cw:request-context" = "cw:request-context"): void => {
      if (window.parent === window || !hostOrigin) return;
      const requestId = tracker.issueProbe();
      postToHost({ type, requestId });
    },
    [hostOrigin, postToHost, tracker],
  );
  const { scanning, invalidateScan, prepareScan } = useInstallationScans(bridge, (scan) => {
    setContext((previous) => (previous?.connected ? { ...previous, installationScan: scan } : previous));
    const avatar = latestHostContext.current?.characterAvatar;
    if (avatar !== undefined && avatar !== scan.scope.character) requestHostContext();
  });
  const markHostMutated = useCallback((): void => {
    invalidateScan();
    requestHostContext("cw:request-context");
  }, [invalidateScan, requestHostContext]);
  function prepareInstallInspection(): void {
    invalidateScan();
    setConversionReceipt(null);
    setRepairReceipt(null);
    // The previous scan predates a possible write. Reopen scope selection and refresh
    // available (possibly new) books without changing the saved selection or starting a scan.
    setContext((previous) => (previous ? { ...previous, installationScan: null } : previous));
    requestHostContext();
  }
  function updateInstallationScan(result: InstallCompletion): void {
    invalidateScan();
    setContext((previous) =>
      previous?.connected
        ? { ...previous, installationScan: mergeInstallationScan(previous.installationScan, result.scan) }
        : previous,
    );
  }
  const mutations = useHostMutations({
    instances: context?.installationScan?.instances,
    getInstallBlock,
    getClientAuth,
    bridge,
    me,
    login,
    setError,
    pushToast,
    dismissToastByKey,
    requestHostContext,
    onCompleted: updateInstallationScan,
  });
  async function rescanInstalls(worldbooks?: string[]): Promise<void> {
    if (!bridge || scanning) return;
    const scan = prepareScan(worldbooks);
    setConversionReceipt(null);
    setRepairReceipt(null);
    setError(null);
    await scan((error) => setError(`扫描失败：${error.message}`, error.detail));
  }
  function convertLegacy(worldbooks: string[]): Promise<void> {
    return writeAndRescan(worldbooks, "转换", "旧格式转换", setConverting, setConversionReceipt, (host) =>
      host.convertLegacy(worldbooks),
    );
  }
  async function repairAmbiguous(worldbooks: string[], repairIds: string[]): Promise<void> {
    if (repairIds.length === 0) return;
    const recordOnly =
      repairIds.length === 1 &&
      context?.installationScan?.ambiguous.some(
        (item) => item.repair?.kind === "recover-record" && item.repair.id === repairIds[0],
      );
    await writeAndRescan(
      worldbooks,
      "修复",
      "异常项修复",
      setRepairing,
      setRepairReceipt,
      (host) => host.repairAmbiguous(worldbooks, repairIds),
      recordOnly,
    );
  }
  async function writeAndRescan<T>(
    worldbooks: string[],
    label: string,
    failureLabel: string,
    setBusy: (busy: boolean) => void,
    setReceipt: (receipt: (T & { scope: LegacyConversionReceipt["scope"] }) | null) => void,
    write: (host: InstallBridge) => Promise<T>,
    recordOnly = false,
  ): Promise<void> {
    if (!bridge || converting || repairing || scanning) return;
    const blocked = getInstallBlock();
    if (blocked) {
      setError(blocked);
      return;
    }
    setBusy(true);
    setReceipt(null);
    setError(null);
    dismissToastByKey("host-install-completion");
    const rescanBooks = context?.installationScan?.scope.worldbooks ?? worldbooks;
    const rescan = prepareScan(rescanBooks);
    const scope = { worldbooks: rescanBooks, character: context?.installationScan?.scope.character ?? null };
    let writeError: { message: string; detail: string | null } | null = null;
    try {
      setReceipt({ ...(await write(bridge)), scope });
    } catch (reason) {
      const formatted = formatUserErrorDetail(reason);
      const primary = recordOnly
        ? `请重新扫描确认安装记录。恢复操作不改动作品内容。${formatted.message}`
        : /^(?:转换中途出错|修复中途出错)/.test(formatted.message)
          ? formatted.message
          : `${failureLabel}失败，可能已有部分写入；请检查世界书和重新扫描结果：${formatted.message}`;
      writeError = { message: primary, detail: formatted.detail };
      setError(primary, formatted.detail);
    } finally {
      await rescan((rescanError) => {
        const prefix = writeError ? `${writeError.message.replace(/[。；]+$/, "")}；` : "";
        const combinedDetail = [writeError?.detail, rescanError.detail].filter(Boolean).join("\n") || null;
        setError(`${prefix}${label}后重新扫描失败，请手动重新扫描并检查世界书：${rescanError.message}`, combinedDetail);
      });
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!embedded) return;
    if (window.parent === window || !hostOrigin) {
      const missing: HostContext = { connected: false, error: MISSING_HOST_ORIGIN_ERROR };
      latestHostContext.current = missing;
      setContext((current) => current ?? missing);
      return;
    }
    if (context !== null) return;
    const timer = window.setTimeout(() => {
      setContext((current) => {
        if (current !== null) return current;
        const timedOut: HostContext = { connected: false, error: HANDSHAKE_TIMEOUT_ERROR };
        latestHostContext.current = timedOut;
        return timedOut;
      });
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [embedded, hostOrigin, context]);
  useHostMessages({
    hasUnsavedChanges,
    postToHost,
    requestHostContext,
    receiveHostContext: (data) => tracker.receiveContext(data),
    embedded,
    hostOrigin,
    hasContext: context !== null,
    onContext: (next) => {
      if (!next.connected || next.installationScan || !matchesCharacter(next, latestHostContext.current)) {
        invalidateScan();
      }
      setContext((previous) => {
        const merged =
          next.connected &&
          next.installationScan === null &&
          previous?.connected &&
          previous.installationScan &&
          matchesCharacter(next, previous, previous.installationScan.scope.character)
            ? { ...next, installationScan: previous.installationScan }
            : next;
        latestHostContext.current = merged;
        return merged;
      });
      if (!next.connected) {
        // A lost context revokes previews. A dispatched write still needs its receipt.
        mutations.setInstallTarget((target) => (target?.confirmation ? target : null));
        mutations.setInstanceChoice(null);
        if (next.duplicateHost && next.error) setError(next.error);
      }
    },
  });
  const unverifiedChannel =
    context?.connected &&
    context.installCompatibility?.state === "client_unverified" &&
    !context.installCompatibility.publishedAt
      ? (context.clientChannel ?? "stable")
      : null;
  useEffect(() => {
    if (!unverifiedChannel) return;
    const controller = new AbortController();
    void api
      .clientVersion(unverifiedChannel, controller.signal)
      .then((info) => {
        const publishedAt = typeof info.publishedAt === "string" ? info.publishedAt.trim() : "";
        if (!publishedAt || controller.signal.aborted) return;
        setContext((previous) => {
          if (
            !previous?.connected ||
            (previous.clientChannel ?? "stable") !== unverifiedChannel ||
            previous.installCompatibility?.state !== "client_unverified" ||
            previous.installCompatibility.publishedAt
          ) {
            return previous;
          }
          const updated: HostContext = {
            ...previous,
            installCompatibility: { ...previous.installCompatibility, publishedAt },
          };
          latestHostContext.current = updated;
          return updated;
        });
      })
      .catch(() => {
        // Keep the generic refresh guidance when version lookup fails.
      });
    return () => controller.abort();
  }, [unverifiedChannel]);
  const scan = context?.installationScan;
  const installationState = useMemo(() => createInstallationStateLookup(scan), [scan]);
  // Older hosts may report a chat speaker even though the scan explicitly found no character.
  const displayContext = useMemo(
    () =>
      context?.installationScan?.scope.character === null && context.characterName
        ? { ...context, characterName: null }
        : context,
    [context],
  );
  const { connectionStatus, connectionLabel, connectionTitle, installBlock } = hostConnectionStatus(
    displayContext,
    embedded,
  );
  const worldbookManagerSupported = isWorldbookManagerSupported(displayContext);
  return {
    installationState,
    hostOrigin,
    context: displayContext,
    connectionStatus,
    connectionLabel,
    connectionTitle,
    installBlock,
    postToHost,
    requestHostContext,
    prepareInstallInspection,
    bridge,
    worldbookBridge,
    worldbookManagerSupported,
    markHostMutated,
    scanning,
    converting,
    conversionReceipt,
    convertLegacy,
    repairing,
    repairReceipt,
    repairAmbiguous,
    rescanInstalls,
    ...mutations,
  };
}
