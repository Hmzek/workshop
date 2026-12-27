import type { WorldbookManagerSnapshot, WorldbookToggleChange } from "@workshop/contracts";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { formatUserErrorDetail, type UserFacingError } from "../../api";
import type { WorldbookBridge } from "../../lib/worldbook-bridge";
import { displayWorldbookName } from "../../lib/worldbookNames";
import type { HostWorldbooks } from "../installed/scanScope";
import { reconcilePendingAfterSnapshotRefresh } from "./worldbookManagerModel";

export function useWorldbookSnapshot(bridge: WorldbookBridge | null, worldbooks: HostWorldbooks | null | undefined) {
  const [loaded, setLoaded] = useState<{
    snapshot: WorldbookManagerSnapshot;
    contextAtRead: typeof worldbooks;
    needsVerification?: boolean;
  } | null>(null);
  const snapshot = loaded?.snapshot ?? null;
  // A snapshot can discover new books, but it cannot supersede a host
  // context received after its request (including a switch to another card).
  const effectiveBindings =
    worldbooks && loaded?.contextAtRead !== worldbooks ? worldbooks : (snapshot?.worldbooks ?? worldbooks);

  const replaceSnapshot = useCallback(
    (next: WorldbookManagerSnapshot | null) => {
      setLoaded(next ? { snapshot: next, contextAtRead: worldbooks } : null);
    },
    [worldbooks],
  );

  // A receipt can update local values without confirming the other rows.
  // A mismatched detail read also means this snapshot needs a fresh check.
  const requireVerification = useCallback((next?: WorldbookManagerSnapshot | null) => {
    setLoaded((current) =>
      current ? { ...current, snapshot: next ?? current.snapshot, needsVerification: true } : null,
    );
  }, []);

  const live = useRef<{ bridge: WorldbookBridge; worldbooks: typeof worldbooks } | null>(null);
  useLayoutEffect(() => {
    live.current = bridge ? { bridge, worldbooks } : null;
    return () => {
      live.current = null;
    };
  }, [bridge, worldbooks]);

  async function verifyTargets(
    changes: readonly WorldbookToggleChange[],
    edits: ReadonlyMap<string, boolean>,
  ): Promise<{ pending: Map<string, boolean>; error: UserFacingError } | null> {
    const connection = live.current;
    const books = [...new Set(changes.map((item) => item.bookName))];
    const scope = "「" + books.map(displayWorldbookName).join("」、「") + "」";
    try {
      if (!connection || !snapshot) throw new Error("酒馆连接已中断。");
      const check = await connection.bridge.snapshotWorldbooks(books);
      if (connection !== live.current) throw new Error("核对期间酒馆连接或目录已变化。");
      if (check.failures.length) throw new Error("部分世界书读取失败。");
      const retry = reconcilePendingAfterSnapshotRefresh(snapshot.entries, check.entries, edits);
      if (!retry.unverified) return null;
      return {
        pending: retry.pending,
        error: {
          message: `核对世界书${scope}时，有 ${retry.unverified} 项已变化或不再可用，已移除对应的勾选。本次未写入，请刷新所选世界书后重新核对。`,
          detail: null,
        },
      };
    } catch (reason) {
      const error = formatUserErrorDetail(reason);
      return {
        pending: new Map(edits),
        error: { ...error, message: `未能核对世界书${scope}的原条目，本次未写入。${error.message} 请稍后重试。` },
      };
    }
  }

  return {
    snapshot,
    effectiveBindings,
    replaceSnapshot,
    requireVerification,
    verifyTargets:
      !worldbooks || loaded?.needsVerification || loaded?.contextAtRead !== worldbooks ? verifyTargets : null,
  };
}
