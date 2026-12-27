import type { InstallAnomalyKind, InstallFileSet, InstallInstance, InstallProject } from "@workshop/contracts";
import type { InstallBridge } from "../../lib/install-bridge";
import { type BatchStep, type BatchUpdateOptions, confirmBatchPreview } from "./batchQueue";
import { installedCopyLabel, localChangeRisk, matchesInstallIntent, previewNotices } from "./installReview";

export interface BatchUpdatePlan<T extends { instance: InstallInstance }> {
  clean: T[];
  baselineUnknown: T[];
  localChanged: T[];
}

export function partitionBatchUpdateItems<T extends { instance: InstallInstance }>(
  items: readonly T[],
): BatchUpdatePlan<T> {
  const clean: T[] = [];
  const baselineUnknown: T[] = [];
  const localChanged: T[] = [];
  for (const item of items) {
    if (item.instance.state === "clean") clean.push(item);
    else if (item.instance.state === "localChanged") localChanged.push(item);
    else baselineUnknown.push(item);
  }
  return { clean, baselineUnknown, localChanged };
}

export interface BatchUpdateSelectionOptions {
  includeBaselineUnknown?: boolean;
  includeLocalChanged?: boolean;
}

export function selectBatchUpdateItems<T extends { instance: InstallInstance }>(
  plan: BatchUpdatePlan<T>,
  options: BatchUpdateSelectionOptions = {},
): T[] {
  return [
    ...plan.clean,
    ...(options.includeBaselineUnknown ? plan.baselineUnknown : []),
    ...(options.includeLocalChanged ? plan.localChanged : []),
  ];
}

export type BatchUpdateItemOptions = Pick<
  BatchUpdateOptions,
  "allowBaselineUnknown" | "allowLocalChanged" | "bookLabels"
>;

export async function updateBatchItem(
  instance: InstallInstance,
  load: () => Promise<{ project: InstallProject; files: InstallFileSet }>,
  bridge: Pick<InstallBridge, "preview" | "cancel" | "confirm">,
  isCancelled: () => boolean,
  options: BatchUpdateItemOptions = {},
): Promise<BatchStep> {
  const allowBaselineUnknown = options.allowBaselineUnknown === true;
  const allowLocalChanged = options.allowLocalChanged === true;
  const skip = (reason: string) => ({
    status: "skipped" as const,
    detail: `${installedCopyLabel(instance, options.bookLabels?.displayBook)}：${reason}，请单独更新。`,
  });
  if (instance.state === "localChanged" && !allowLocalChanged) return skip("有本地修改");
  if (instance.state === "baselineUnknown" && !allowBaselineUnknown) return skip("无法核对原始内容");
  const { project, files } = await load();
  if (isCancelled()) return { status: "cancelled" };
  if (files.worldbook && !instance.location.worldbook) {
    return skip("新版本需要选择世界书");
  }

  const usesCharacter = Boolean(files.regex || files.start);
  if (usesCharacter && !instance.location.character) {
    return skip("新版本需要指定角色卡");
  }

  // The host rescans during preview. Never rely on the earlier list alone to authorize a write.
  const intent = { action: "update" as const, instanceId: instance.instanceId, project, files };
  const preview = await bridge.preview(intent);
  const cancelled = isCancelled();
  const risk = localChangeRisk(preview);
  // When state is baselineUnknown, the host populates playerChanges with current owned items
  // (before === null). Any entry with before !== null indicates a verified diff against a baseline.
  // Only permit baselineUnknown or localChanged on preview if the user explicitly opted in AND
  // the item already had that state before preview (never silently overwrite newly drifted items).
  const hasKnownEditDiff =
    risk === "edited" || (risk === "unknown" && preview.playerChanges.some((change) => change.before !== null));
  const unsafeEdited = hasKnownEditDiff && !(allowLocalChanged && instance.state === "localChanged");
  const unsafeUnknown = risk === "unknown" && !(allowBaselineUnknown && instance.state === "baselineUnknown");
  const unsafeRisk = unsafeEdited || unsafeUnknown;
  if (
    cancelled ||
    unsafeRisk ||
    !matchesInstallIntent(intent, preview, instance) ||
    preview.target.character !== (usesCharacter ? instance.location.character : null)
  ) {
    await bridge.cancel(preview.previewId).catch(() => undefined);
    return cancelled
      ? { status: "cancelled" }
      : skip(unsafeEdited ? "有本地修改" : unsafeUnknown ? "无法核对原始内容" : "安装状态已变化");
  }
  // Overwrite consent only covers components of the selected copy. The host
  // can also list a separate card opening, untouched unless the release supplies one.
  const unselected = preview.changes.find(({ kind, before }) => {
    if (before === null) return false;
    if (kind === "regex") return !preview.instance?.regexCount || preview.instance.regexCount !== instance.regexCount;
    if (kind === "start")
      return preview.instance?.startCount ? preview.instance.startCount !== instance.startCount : Boolean(files.start);
    return false;
  });
  if (unselected) {
    await bridge.cancel(preview.previewId).catch(() => undefined);
    const warnings = previewNotices(preview).flatMap((notice) =>
      notice.kind === "host_write_risk" ? [notice.message] : [],
    );
    const component = unselected.kind === "start" ? "开局设定" : "正则";
    return skip([...warnings, `更新可能覆盖或移除未选中的${component}`].join(" "));
  }
  const allowedAnomalyKinds = new Set<InstallAnomalyKind>();
  if (allowLocalChanged && instance.state === "localChanged") allowedAnomalyKinds.add("local_modified");
  if (allowBaselineUnknown && instance.state === "baselineUnknown") allowedAnomalyKinds.add("baseline_unknown");
  return confirmBatchPreview(bridge, preview, { allowedAnomalyKinds, bookLabels: options.bookLabels });
}
