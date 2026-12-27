import type { WorldbookManagerBindings } from "@workshop/contracts";

type Bindings = Partial<WorldbookManagerBindings> | null | undefined;

function distinctNames(names: (string | null | undefined)[]) {
  return [...new Set(names.filter((name): name is string => typeof name === "string" && name.trim().length > 0))];
}

export function boundWorldbookNames(books: Bindings) {
  return distinctNames([books?.primary, ...(books?.additional ?? []), books?.chat, ...(books?.global ?? [])]);
}

// A binding may outlive a book. Reserve its name on both screens without
// offering it as an installation target or adding it to the scan scope.
export function knownWorldbookNames(books: Bindings) {
  return distinctNames([...(books?.available ?? []), ...boundWorldbookNames(books)]);
}

const whitespace: Record<string, string> = { " ": "空格", "\t": "制表符", "\n": "换行", "\r": "回车", "\f": "换页" };

// HTML collapses whitespace in both option labels and normal text. Reserve all
// literal names before marking collisions. Only use the result for display.
export function whitespaceLabels(names: Iterable<string>) {
  const groups = new Map<string, string[]>();
  // The manager sorts books, but the installer keeps host order. Allocate
  // colliding markers in the same order without reordering either list.
  for (const name of [...new Set(names)].sort()) {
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
      // A literal name can itself be called “〔空格〕Other”.
      while (reserved.has(label)) label = `空白已标 · ${label}`;
      reserved.add(label);
      labels.set(name, label);
    }
  }
  const display = (name?: string | null) => (name ? (labels.get(name) ?? name) : "");
  return { display, ambiguous: (name: string) => labels.has(name) };
}

export type NameLabels = ReturnType<typeof whitespaceLabels>;

export function filterNamedOptions(names: string[], search: string, display: (name: string) => string) {
  const query = search.trim().toLowerCase();
  return query
    ? names.filter((name) => name.toLowerCase().includes(query) || display(name).toLowerCase().includes(query))
    : names;
}
