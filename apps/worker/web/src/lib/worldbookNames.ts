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

// A scan, a pending migration and an open manager can see different books.
// Encode each name independently. Escape literal markers, including already
// escaped ones, so a later addition or removal cannot reassign a label.
export function displayWorldbookName(name?: string | null) {
  return (name ?? "").replace(
    /〔(?:原文·)*(?:空格|[0-9]+个空格|制表符|换行|回车|换页)〕|^ +| +$| {2,}|[\t\n\r\f]/g,
    (run) => (run.startsWith("〔") ? `〔原文·${run.slice(1)}` : `〔${whitespace[run] ?? `${run.length}个空格`}〕`),
  );
}

// Only the decision to repeat a name in a badge or receipt needs the list.
export function whitespaceLabels(names: Iterable<string>) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  const collapsed = (name: string) => name.replace(/[ \t\n\r\f]+/g, " ").replace(/^ | $/g, "");
  for (const name of new Set(names)) {
    const key = collapsed(name);
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  return { display: displayWorldbookName, ambiguous: (name: string) => repeated.has(collapsed(name)) };
}

export type NameLabels = ReturnType<typeof whitespaceLabels>;

export function filterNamedOptions(names: string[], search: string, display: (name: string) => string) {
  const query = search.trim().toLowerCase();
  return query
    ? names.filter((name) => name.toLowerCase().includes(query) || display(name).toLowerCase().includes(query))
    : names;
}
