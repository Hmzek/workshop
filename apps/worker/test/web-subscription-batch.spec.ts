import { expect, it } from "vitest";
import {
  emptyBatch,
  selectedSubscriptions,
  subscriptionBatch,
  subscriptionTarget,
} from "../web/src/features/projects/subscriptionBatch";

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

it("matches existing books and bindings by exact name, trimming only new names", () => {
  const available = { ...books, available: [...books.available, " main", "extra "] };
  for (const name of available.available) {
    const state = subscriptionBatch(emptyBatch, { type: "target", name });
    const target = subscriptionTarget(state, available, "Alice");
    expect(target.alreadyBound).toBe(name === "main" || name === "extra");
    expect(target.options.targetWorldbook).toBe(name);
    expect(target.options.createWorldbook).not.toBe(true);
    expect(subscriptionTarget(state, available, null).alreadyBound).toBe(false);
  }
  const stale = { ...emptyBatch, targetWorldbook: " main" };
  expect(subscriptionTarget(stale, books, "Alice")).toMatchObject({ missing: true, options: { targetWorldbook: "" } });
  const create = { ...emptyBatch, targetWorldbook: " new ", createWorldbook: true };
  expect(subscriptionTarget(create, books, "Alice").options.targetWorldbook).toBe("new");
});
