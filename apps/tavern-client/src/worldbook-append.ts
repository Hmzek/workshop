import { parseExactUid, readTrimmedWorldbookDisplayName, readWorldbookRowName } from "./host-entry-primitives.js";
import { projectWorldbook } from "./host-projection.js";
import { copy, identity, type Row, stable } from "./install-model.js";
import { classifyWorldbookRow } from "./project-ownership.js";
import { isIndex, readIndex, updateIndex } from "./workshop-yaml.js";

export type NativeBook = Record<string, unknown> & { entries: Record<string, Row> };
export type AppendDifference = { item: string; field: string; current: unknown; saved: unknown; result: unknown };

export function isNativeBook(value: unknown): value is NativeBook {
  if (!value || typeof value !== "object" || !("entries" in value)) return false;
  const entries = value.entries;
  return Boolean(
    entries &&
      typeof entries === "object" &&
      !Array.isArray(entries) &&
      Object.values(entries).every((row) => row && typeof row === "object" && !Array.isArray(row)),
  );
}

export function appendOnlyChange(before: Row[], after: Row[]) {
  if (
    after.length <= before.length ||
    !before.every((row, index) => {
      const next = after[index]!;
      return (
        stable(row) === stable(next) ||
        (isIndex(row) && isIndex(next) && stable({ ...row, content: next.content }) === stable(next))
      );
    })
  )
    return null;
  try {
    const prior = readIndex(before),
      next = readIndex(after);
    const added = next.filter((project) => !prior.some((old) => old.project_id === project.project_id));
    if (added.length !== 1 || stable(next.filter((project) => project !== added[0])) !== stable(prior)) return null;
    const entries = after.slice(before.length).filter((row) => !isIndex(row));
    if (!entries.length || entries.some((row) => identity(row)?.projectId !== added[0]!.project_id)) return null;
    return { project: added[0]!, entries, index: after.find(isIndex)! };
  } catch {
    return null;
  }
}

// Encode only new Workshop entries from the existing canonical host projection.
// Existing native entries, plugin fields, and book metadata are never re-encoded.
function toNewNativeRow(row: Row, uid: number, displayIndex: number): Row {
  const { name, enabled, strategy, position, recursion, effect, ...rest } = projectWorldbook(row);
  const s = strategy as Row,
    secondary = s.keys_secondary as Row,
    p = position as Row,
    r = recursion as Row,
    e = effect as Row;
  return {
    ...rest,
    uid,
    displayIndex,
    comment: String(name),
    disable: !enabled,
    constant: s.type === "constant",
    selective: s.type === "selective",
    vectorized: s.type === "vectorized",
    key: (s.keys as unknown[]).map(String),
    keysecondary: (secondary.keys as unknown[]).map(String),
    selectiveLogic: ["and_any", "not_all", "not_any", "and_all"].indexOf(String(secondary.logic)),
    scanDepth: s.scan_depth === "same_as_global" ? null : s.scan_depth,
    position: [
      "before_character_definition",
      "after_character_definition",
      "before_author_note",
      "after_author_note",
      "at_depth",
      "before_example_messages",
      "after_example_messages",
      "outlet",
    ].indexOf(String(p.type)),
    role: ["system", "user", "assistant"].indexOf(String(p.role)),
    depth: p.depth,
    order: p.order,
    useProbability: true,
    excludeRecursion: r.prevent_incoming,
    preventRecursion: r.prevent_outgoing,
    delayUntilRecursion: r.delay_until ?? false,
    sticky: e.sticky,
    cooldown: e.cooldown,
    delay: e.delay,
  };
}

function allocate(book: NativeBook) {
  const used = new Set([...Object.keys(book.entries), ...Object.values(book.entries).map((row) => String(row.uid))]);
  let index = Object.values(book.entries).reduce((max, row) => Math.max(max, Number(row.displayIndex) || 0), -1) + 1;
  return (row: Row) => {
    let uid = parseExactUid(row.uid) ?? 0;
    while (used.has(String(uid))) uid = uid === Number.MAX_SAFE_INTEGER ? 0 : uid + 1;
    used.add(String(uid));
    return toNewNativeRow(row, uid, index++);
  };
}

const fieldLabels: Record<string, string> = {
  content: "正文",
  comment: "名称",
  disable: "停用状态",
  key: "主关键词",
  keysecondary: "次关键词",
  order: "插入顺序",
  position: "插入位置",
  useProbability: "概率开关",
  probability: "触发概率",
};

// Only known optional null/default fields with matching meanings in both
// the existing projection and SillyTavern's entry template are harmless.
const implicitDefaults = projectWorldbook({});
const defaultFields = new Set([
  "caseSensitive",
  "matchWholeWords",
  "useGroupScoring",
  "ignoreBudget",
  "group",
  "groupWeight",
  "groupOverride",
]);

function differences(
  item: string,
  current: Row,
  saved: Row,
  result: Row,
  entry = false,
  skipDisable = false,
): AppendDifference[] {
  return [...new Set([...Object.keys(current), ...Object.keys(saved)])].flatMap((key) => {
    if (skipDisable && key === "disable") return [];
    if (stable(current[key]) === stable(saved[key]) && (current[key] === undefined) === (saved[key] === undefined))
      return [];
    if (
      entry &&
      defaultFields.has(key) &&
      (current[key] === undefined || saved[key] === undefined) &&
      stable(current[key] === undefined ? implicitDefaults[key] : current[key]) ===
        stable(saved[key] === undefined ? implicitDefaults[key] : saved[key])
    )
      return [];
    return [{ item, field: fieldLabels[key] ?? key, current: current[key], saved: saved[key], result: result[key] }];
  });
}

export function planNativeAppend(
  name: string,
  current: NativeBook,
  saved: NativeBook,
  change: NonNullable<ReturnType<typeof appendOnlyChange>>,
) {
  const target = copy(saved);
  const originalRows = Object.values(saved.entries);
  // A still-existing project on disk cannot be treated as a fresh install.
  const projectId = change.project.project_id;
  const ownsProject = (row: Row) => {
    const owner = classifyWorldbookRow(row);
    return (
      (owner.kind === "owned" && owner.projectId === projectId) ||
      (owner.kind === "cross_project_conflict" && owner.projectIds.includes(projectId))
    );
  };
  if (
    [originalRows, Object.values(current.entries)].some(
      (rows) => rows.some(ownsProject) || readIndex(rows).some((p) => p.project_id === projectId),
    )
  ) {
    throw new Error("已保存世界书中已有此作品，请重新加载酒馆并扫描后操作。");
  }
  const incomingNames = new Set(change.entries.map(readTrimmedWorldbookDisplayName).filter(Boolean));
  if (
    Object.entries(saved.entries).some(
      ([key, row]) =>
        incomingNames.has(readTrimmedWorldbookDisplayName(row)) &&
        readTrimmedWorldbookDisplayName(current.entries[key] ?? {}) !== readTrimmedWorldbookDisplayName(row),
    )
  ) {
    throw new Error("已保存世界书出现本次预览中没有的同名条目，请重新加载酒馆并扫描。");
  }
  const indices = Object.entries(saved.entries).filter(([, row]) => isIndex(row));
  if (indices.length > 1) throw new Error("已保存世界书的工坊安装记录有冲突，请重新扫描。");
  const nextNative = allocate(target);
  const written = new Map<string, Row>();
  for (const row of change.entries) {
    const native = nextNative(row);
    written.set(String(native.uid), native);
  }
  if (indices[0]) {
    const [key, index] = indices[0];
    const updated = updateIndex([index], null, change.project)[0]!;
    written.set(key, { ...index, content: updated.content });
  } else {
    // There was no saved index. New index contains only this install's project.
    const [index] = updateIndex([], null, change.project);
    const native = nextNative({ ...index, uid: change.index.uid });
    written.set(String(native.uid), native);
  }
  Object.assign(target.entries, Object.fromEntries(written));
  const conflicts = nativeBookDifferences(name, current, saved, target);
  return { target, conflicts, written };
}

/** Describe only current/saved discrepancies that the host's whole-file
 * save resolves. A selected toggle already authorizes its own disable bit. */
export function nativeBookDifferences(
  name: string,
  current: NativeBook,
  saved: NativeBook,
  target: NativeBook,
  toggledKeys: ReadonlySet<string> = new Set(),
) {
  const { entries: _currentRows, ...currentHeader } = current;
  const { entries: _savedRows, ...savedHeader } = saved;
  const { entries: _targetRows, ...targetHeader } = target;
  const conflicts = differences(`世界书「${name}」`, currentHeader, savedHeader, targetHeader);
  for (const key of new Set([...Object.keys(current.entries), ...Object.keys(saved.entries)])) {
    const live = current.entries[key],
      disk = saved.entries[key],
      result = target.entries[key];
    const item = `世界书「${name}」 / ${readWorldbookRowName(live ?? disk ?? {})}`;
    if (!live || !disk) conflicts.push({ item, field: "条目是否存在", current: live, saved: disk, result });
    else conflicts.push(...differences(item, live, disk, result!, true, toggledKeys.has(key)));
  }
  return conflicts;
}
