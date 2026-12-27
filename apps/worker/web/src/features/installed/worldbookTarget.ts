import type { HostWorldbooks } from "./scanScope";

const whitespace: Record<string, string> = { " ": "空格", "\t": "制表符", "\n": "换行", "\r": "回车", "\f": "换页" };

// Native options collapse HTML whitespace. Mark only the variants that would look alike.
function bookLabels(names: ReadonlySet<string>) {
  const groups = new Map<string, string[]>();
  for (const name of names) {
    const key = name.replace(/[ \t\n\r\f]+/g, " ").replace(/^ | $/g, "");
    const group = groups.get(key);
    if (group) group.push(name);
    else groups.set(key, [name]);
  }
  const labels = new Map<string, string>();
  const reserved = new Set(groups.keys());
  for (const [key, group] of groups) {
    if (group.length === 1) continue;
    for (const name of group) {
      if (name === key) {
        labels.set(name, name);
        continue;
      }
      let label = name.replace(/^ +| +$| {2,}|[\t\n\r\f]/g, (run) => `〔${whitespace[run] ?? `${run.length}个空格`}〕`);
      // A real book can itself be called “〔空格〕Other”.
      while (reserved.has(label)) label = `空白已标 · ${label}`;
      reserved.add(label);
      labels.set(name, label);
    }
  }
  const displayBook = (name?: string | null) => (name ? (labels.get(name) ?? name) : "");
  const receiptTitle = (title: string, name: string | null) =>
    name && labels.has(name) ? `${title} · 世界书「${displayBook(name)}」` : title;
  return { displayBook, receiptTitle };
}

export function buildWorldbookGroups(worldbooks: HostWorldbooks | null | undefined, scanned: readonly string[] = []) {
  const primary = worldbooks?.primary ?? null;
  const additional = new Set(worldbooks?.additional ?? []);
  const chat = worldbooks?.chat ?? null;
  const available = [...new Set(worldbooks?.available ?? [])];
  // Use the whole host list, even when the scan or confirmation contains just one copy.
  // Old scan names can help distinguish receipts but must never become selectable targets.
  const known = new Set([...available, ...scanned]);
  const current = bookLabels(known);
  // A new target is absent from the host list until after confirmation. Reserve
  // its literal name alongside the source for both preview and recovery.
  function labelsFor(...targets: (string | null | undefined)[]) {
    const extra = targets.filter((name): name is string => Boolean(name && !known.has(name)));
    return extra.length ? bookLabels(new Set([...known, ...extra])) : current;
  }
  const bound: Array<{ name: string; label: string }> = [];
  const unbound: Array<{ name: string; label: string }> = [];

  for (const name of available) {
    const title = current.displayBook(name);
    const tags: string[] = [];
    if (name === primary) tags.push("主世界书");
    if (additional.has(name)) tags.push("附加世界书");
    if (chat && name === chat) tags.push("聊天世界书");
    if (tags.length > 0) {
      bound.push({ name, label: `${title}（${tags.join(" / ")}）` });
    } else {
      unbound.push({ name, label: `${title}（未绑定）` });
    }
  }
  const optionGroups = [
    { label: "当前角色卡 / 聊天世界书", options: bound },
    { label: "未绑定世界书", options: unbound },
  ].filter((group) => group.options.length > 0);
  return { primary, additional, available, optionGroups, ...current, labelsFor };
}

export type WorldbookGroups = ReturnType<typeof buildWorldbookGroups>;
export type DisplayBook = WorldbookGroups["displayBook"];
export type BookLabels = ReturnType<typeof bookLabels>;

// A host book name is an exact identifier. Only new names are typed text.
// Single installs may preview a missing target. The batch picker only offers
// available books, so its placeholder must never carry a hidden write target.
export function resolveWorldbookTarget(
  input: string,
  create: boolean,
  books: Pick<WorldbookGroups, "available" | "primary" | "additional">,
  character: string | null,
  mode: "single" | "batch",
) {
  const listed = books.available.includes(input);
  const selectable = input.trim() && (listed || mode === "single");
  const targetWorldbook = create ? input.trim() : selectable ? input : "";
  const alreadyBound =
    !create &&
    Boolean(targetWorldbook && character) &&
    (targetWorldbook === books.primary || books.additional.has(targetWorldbook));
  return {
    value: create ? input : targetWorldbook,
    alreadyBound,
    options: { targetWorldbook, createWorldbook: create },
  };
}
export type WorldbookTarget = ReturnType<typeof resolveWorldbookTarget>;
