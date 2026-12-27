import { expect, it } from "vitest";
import { buildWorldbookGroups, resolveWorldbookTarget } from "../web/src/features/installed/worldbookTarget";
import {
  emptyBatch,
  selectedSubscriptions,
  subscriptionBatch,
} from "../web/src/features/subscriptions/subscriptionBatch";

const books = { primary: "main", additional: new Set(["extra"]), available: ["other", "main", "extra"] };

it("starts with search matches, expands to all subscriptions and drops removed rows in list order", () => {
  const first = { id: "1" },
    match = { id: "2" },
    last = { id: "3" };
  const subscribed = [first, match, last];
  const opened = subscriptionBatch(emptyBatch, { type: "open", visible: [match], books });
  expect(selectedSubscriptions(subscribed, opened.selectedIds)).toEqual([match]);
  const all = subscriptionBatch(opened, { type: "selectAll", subscribed });
  expect(selectedSubscriptions([last, { id: "new" }, first], all.selectedIds)).toEqual([last, first]);
});

it("includes new targets in the preview and receipt labels without making them selectable", () => {
  const source = "远洋 航线";
  const target = "远洋  航线";
  const books = buildWorldbookGroups({ available: [source] });
  const pending = books.labelsFor(source, target);
  expect(pending.displayBook(target)).toBe("远洋〔2个空格〕航线");
  expect(pending.displayBook(target)).not.toBe(pending.displayBook(source));
  expect(books.available).toEqual([source]);

  const literal = pending.displayBook(target);
  const next = buildWorldbookGroups({ available: [source, target] }).labelsFor(target, literal);
  expect(next.displayBook(literal)).toBe("远洋〔原文·2个空格〕航线");
  expect(next.displayBook(target)).toBe(pending.displayBook(target));
});

it("distinguishes collapsed book names without changing selectable identities or unrelated labels", () => {
  const available = [" Other", "Other", "  Other", "Other ", "Other  ", "A B", "A  B", "〔空格〕Other", " Solo "];
  const options = buildWorldbookGroups({ available }).optionGroups.flatMap((group) => group.options);
  expect(options.map(({ name }) => name)).toEqual(available);
  const labels = options.map(({ label }) => label.trim().replace(/ +/g, " "));
  expect(new Set(labels).size).toBe(available.length);
  for (const name of ["Other", "A B"]) {
    expect(options.find((option) => option.name === name)?.label).toBe(`${name}（未绑定）`);
  }
  expect(labels).toContain("〔空格〕Solo〔空格〕（未绑定）");
  expect(labels).toContain("〔原文·空格〕Other（未绑定）");
});

it("uses the exact selected book for binding and writes, trimming only new names", () => {
  for (const name of ["main", "extra", "other"]) {
    const choice = resolveWorldbookTarget(name, false, books, "Alice", "batch");
    expect(choice.alreadyBound).toBe(name !== "other");
    expect(choice.options).toEqual({ targetWorldbook: name, createWorldbook: false });
    expect(resolveWorldbookTarget(name, false, books, null, "batch").alreadyBound).toBe(false);
  }
  for (const mode of ["batch", "single"] as const) {
    const input = " main ";
    const padded = { ...books, available: [...books.available, input] };
    const existing = resolveWorldbookTarget(input, false, padded, "Alice", mode);
    expect(existing.options.targetWorldbook).toBe(input);
    expect(existing.value).toBe(input);
    expect(existing.alreadyBound).toBe(false);
    const fresh = resolveWorldbookTarget(input, true, padded, "Alice", mode);
    expect(fresh.options).toEqual({ targetWorldbook: "main", createWorldbook: true });
    expect(fresh.value).toBe(input);
  }
});

it("never sends a hidden target when a typed name is absent from the batch picker", () => {
  let state = subscriptionBatch(emptyBatch, { type: "create", checked: true });
  state = subscriptionBatch(state, { type: "target", name: " extra " });
  state = subscriptionBatch(state, { type: "create", checked: false });
  const target = resolveWorldbookTarget(state.targetWorldbook, state.createWorldbook, books, "Alice", "batch");
  expect(target.value).toBe("");
  expect(target.options).toEqual({ targetWorldbook: "", createWorldbook: false });
  expect(target.alreadyBound).toBe(false);
  expect(resolveWorldbookTarget("missing", false, books, "Alice", "single").value).toBe("missing");
});
