import type { InstallScan } from "@workshop/contracts";
import { useCallback, useRef, useState } from "react";
import { formatUserErrorDetail, type UserFacingError } from "../../api";
import type { InstallBridge } from "../../lib/install-bridge";

type ScanWriteResult = {
  scope: Pick<InstallScan["scope"], "worldbooks" | "character">;
  refreshed: boolean;
};

export type LegacyConversionReceipt = ScanWriteResult & { converted: number; skipped: number };
export type AmbiguousRepairReceipt = ScanWriteResult & { repaired: number; skipped: number };

function receiptForScan<T extends ScanWriteResult>(receipt: T | null, scan?: InstallScan | null) {
  if (!receipt || !scan) return null;
  const { worldbooks, character } = receipt.scope;
  return character === scan.scope.character &&
    worldbooks.length === scan.scope.worldbooks.length &&
    worldbooks.every((name) => scan.scope.worldbooks.includes(name))
    ? receipt
    : null;
}

export function useInstallationScans({
  bridge,
  currentScan,
  getInstallBlock,
  setError,
  dismissToastByKey,
  onScan,
}: {
  setError: (message: string | null, detail?: string | null) => void;
  dismissToastByKey: (dedupeKey: string) => void;
  bridge: InstallBridge | null;
  currentScan: InstallScan | null | undefined;
  getInstallBlock: () => string | null;
  onScan: (scan: InstallScan) => void;
}) {
  const [converting, setConverting] = useState(false);
  const [conversionReceipt, setConversionReceipt] = useState<LegacyConversionReceipt | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [repairReceipt, setRepairReceipt] = useState<AmbiguousRepairReceipt | null>(null);
  const conversion = receiptForScan(conversionReceipt, currentScan);
  const repair = receiptForScan(repairReceipt, currentScan);
  const scanWritePending = converting || repairing;
  const scanWriteBlock =
    !scanWritePending && (conversion?.refreshed === false || repair?.refreshed === false)
      ? "上次操作后未能核实扫描结果，请在「已安装」重新扫描后再操作。"
      : null;

  const [scanning, setScanning] = useState(false);
  // Retrying project details can also request a scan. Leave the follow-up read to the pending write.
  const scanBusy = scanWritePending || scanning;
  // A different character or a superseding scan retires the request. A manager
  // save changes the contents, but the same books still need to be read.
  const scanGeneration = useRef(0);
  const managerRevision = useRef(0);
  const markManagerSave = useCallback(() => {
    managerRevision.current += 1;
  }, []);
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
        // Discard a read that spans a save. Retry the read once, never the write.
        for (let attempt = 0; attempt < 2; attempt++) {
          const revision = managerRevision.current;
          const scan = await bridge.scan(worldbooks);
          if (generation !== scanGeneration.current) return;
          if (revision !== managerRevision.current) continue;
          onScan(scan);
          return true;
        }
        onError({ message: "扫描期间酒馆内容再次变化，请稍后重试。", detail: null });
      } catch (reason) {
        if (generation === scanGeneration.current) onError(formatUserErrorDetail(reason));
      } finally {
        if (generation === scanGeneration.current) setScanning(false);
      }
    };
  }
  function clearReceipts() {
    setConversionReceipt(null);
    setRepairReceipt(null);
  }

  async function rescanInstalls(worldbooks?: string[]): Promise<void> {
    if (!bridge || scanBusy) return;
    const scan = prepareScan(worldbooks);
    setError(null);
    if (await scan((error) => setError(`扫描失败：${error.message}`, error.detail))) {
      clearReceipts();
    }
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
      currentScan?.ambiguous.some((item) => item.repair?.kind === "recover-record" && item.repair.id === repairIds[0]);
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
    setReceipt: (receipt: (T & ScanWriteResult) | null) => void,
    write: (host: InstallBridge) => Promise<T>,
    recordOnly = false,
  ): Promise<void> {
    if (!bridge || scanBusy || scanWriteBlock) return;
    const blocked = getInstallBlock();
    if (blocked) {
      setError(blocked);
      return;
    }
    setBusy(true);
    setReceipt(null);
    setError(null);
    dismissToastByKey("host-install-completion");
    const rescanBooks = currentScan?.scope.worldbooks ?? worldbooks;
    const rescan = prepareScan(rescanBooks);
    const scope = { worldbooks: rescanBooks, character: currentScan?.scope.character ?? null };
    let writeError: { message: string; detail: string | null } | null = null;
    let result: T | undefined;
    try {
      result = await write(bridge);
      setReceipt({ ...result, scope, refreshed: false });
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
      const refreshed = await rescan((rescanError) => {
        const prefix = writeError ? `${writeError.message.replace(/[。；]+$/, "")}；` : "";
        const combinedDetail = [writeError?.detail, rescanError.detail].filter(Boolean).join("\n") || null;
        setError(`${prefix}${label}后重新扫描失败，请手动重新扫描并检查世界书：${rescanError.message}`, combinedDetail);
      });
      if (result && refreshed) setReceipt({ ...result, scope, refreshed: true });
      setBusy(false);
    }
  }

  return {
    invalidateScan,
    markManagerSave,
    clearReceipts,
    scanning,
    converting,
    conversionReceipt: conversion,
    scanWritePending,
    scanWriteBlock,
    convertLegacy,
    repairing,
    repairReceipt: repair,
    repairAmbiguous,
    rescanInstalls,
  };
}
