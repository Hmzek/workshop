import type {
  WorldbookToggleChange,
  WorldbookToggleSkippedItem,
  WorldbookToggleUpdatedItem,
} from "@workshop/contracts/worldbook-manager";
import { findNativeEntry, isInternalWorkshopSystemRow, readWorldbookRowName } from "./host-entry-primitives.js";
import { copy, identity, type Row, stable } from "./install-model.js";
import { classifyWorldbookRow } from "./project-ownership.js";
import { type NativeBook, nativeBookDifferences } from "./worldbook-append.js";

function ownedIdentity(row: Row) {
  const ownership = classifyWorldbookRow(row);
  if (ownership.kind === "owned" && ownership.trust === "healthy") return { ownership, identity: identity(row) };
  if (ownership.kind === "unknown" && !ownership.reason) return null;
  // If a selected row carries damaged/conflicting ownership metadata, only
  // identical raw identity carriers can establish that this is still that row.
  return { ownership, content: row.content, extra: row.extra, extensions: row.extensions };
}

function disabled(row: Row) {
  return row.disable === undefined ? false : typeof row.disable === "boolean" ? row.disable : null;
}

function sameTarget(row: Row, reviewed: Row, expectedName: string) {
  return (
    readWorldbookRowName(row) === expectedName &&
    readWorldbookRowName(reviewed) === expectedName &&
    stable(ownedIdentity(row)) === stable(ownedIdentity(reviewed))
  );
}

export function planNativeToggles(
  name: string,
  changes: readonly WorldbookToggleChange[],
  current: NativeBook,
  saved?: NativeBook,
) {
  // Without an independently read saved book, the legacy manager must verify
  // the entire cache against disk before and after writing this plan.
  const singleSnapshot = saved === undefined;
  const target = copy(saved ?? current);
  const updated: WorldbookToggleUpdatedItem[] = [],
    skipped: WorldbookToggleSkippedItem[] = [];
  const keys = new Set<string>();
  let needsSave = false;
  // Old native hosts historically use truthiness for disable; preserve
  // this behavior rather than imposing the newer two-sided bool proof.
  const readDisabled = singleSnapshot ? (row: Row) => Boolean(row.disable) : disabled;
  for (const change of changes) {
    const live = findNativeEntry(current.entries, change.uid),
      disk = saved ? findNativeEntry(saved.entries, change.uid) : live;
    const skip = (reason: string) =>
      skipped.push({ bookName: name, uid: change.uid, expectedName: change.expectedName, reason });
    if (live.status !== "found" || disk.status !== "found") {
      skip(
        live.status === "ambiguous" || disk.status === "ambiguous"
          ? "存在重复 UID，无法安全切换"
          : singleSnapshot
            ? "条目不存在"
            : "当前或已保存世界书中缺少该条目",
      );
      continue;
    }
    const actualName = readWorldbookRowName(live.entry);
    if (
      singleSnapshot ? actualName !== change.expectedName : !sameTarget(live.entry, disk.entry, change.expectedName)
    ) {
      skip(
        singleSnapshot ? `条目名称已变化（当前为「${actualName}」）` : "当前或已保存条目的名称或归属已变化，请重新核对",
      );
      continue;
    }
    if (isInternalWorkshopSystemRow(live.entry) || (saved && isInternalWorkshopSystemRow(disk.entry))) {
      skip("工坊内部系统条目不允许切换");
      continue;
    }
    const liveDisabled = readDisabled(live.entry),
      diskDisabled = saved ? readDisabled(disk.entry) : liveDisabled;
    if (liveDisabled === null || diskDisabled === null) {
      skip("该条目的启用状态无法核实");
      continue;
    }
    const desired = !change.enabled;
    needsSave ||= liveDisabled !== desired || diskDisabled !== desired;
    if (diskDisabled !== desired) target.entries[disk.key]!.disable = desired;
    if (saved) keys.add(disk.key);
    updated.push({ bookName: name, uid: change.uid, name: actualName, enabled: change.enabled });
  }
  return {
    target,
    updated,
    skipped,
    needsSave,
    conflicts: needsSave && saved ? nativeBookDifferences(name, current, saved, target, keys) : [],
  };
}

export function verifyNativeToggles(
  actual: NativeBook,
  expected: NativeBook,
  updated: readonly WorldbookToggleUpdatedItem[],
) {
  return updated.every((change) => {
    const entry = findNativeEntry(actual.entries, change.uid),
      target = findNativeEntry(expected.entries, change.uid);
    return (
      entry.status === "found" &&
      target.status === "found" &&
      sameTarget(entry.entry, target.entry, change.name) &&
      disabled(entry.entry) === !change.enabled
    );
  });
}
