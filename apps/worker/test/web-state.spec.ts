import { MAX_SELECTED_TAGS } from "@workshop/domain";
import { expect, it } from "vitest";
import {
  emptyTaxonomy,
  planTagAddition,
  planTagPrune,
  taxonomyFilters,
} from "../web/src/features/catalogue/taxonomyFilters";
import {
  initialRegexView,
  matchingRegexFiles,
  mergeRegexSelection,
  regexView,
} from "../web/src/features/projects/authoring/regexSelection";
import { closedEditor, collectionEditor, hasCollectionEdits } from "../web/src/features/projects/collectionEditor";
import { countProjects } from "../web/src/features/projects/projectList";
import { refreshedProjects, verifyProjectWrite } from "../web/src/features/projects/projectRefresh";

it("summarizes only presets that lose their last applicable category", () => {
  const tags = ["人类", "时钟塔学院", "自拟标签", "卑女", "教师"];
  expect(planTagPrune(tags, [])).toBeNull();
  expect(planTagPrune(tags, ["世界与事件", "角色"])).toBeNull();
  const plan = planTagPrune(tags, ["世界与事件"]);
  expect(plan?.removed).toEqual(["人类", "卑女", "教师"]);
  expect(plan?.message).toMatch(/人类.*卑女.*3/);
  expect(plan?.message).not.toContain("教师");
});

it("deduplicates a pasted tag list before applying the limit and frees a slot on removal", () => {
  const tags = Array.from({ length: MAX_SELECTED_TAGS }, (_, index) => String(index));
  const full = taxonomyFilters(emptyTaxonomy, { type: "addTags", values: [" 0 ", ...tags, "extra"] });
  expect(full.tags).toEqual(tags);
  expect(full.tagLimitMessage).toBeTruthy();
  const next = taxonomyFilters(full, { type: "toggleTag", value: "0" });
  expect(taxonomyFilters(next, { type: "toggleTag", value: "extra" }).tags).toEqual([...tags.slice(1), "extra"]);
});

it("keeps rejected tags in order while valid, unique tags fill the remaining slots", () => {
  const tags = Array.from({ length: 11 }, (_, i) => String(i));
  const long = "甲".repeat(101);
  const valid = "🌙".repeat(100);
  const values = [" 0 ", long, valid, "a\tb", "人类", "人类"];
  const plan = planTagAddition(tags, values);
  expect(plan.accepted).toEqual([valid]);
  expect(plan.remaining).toEqual([long, "a\tb", "人类"]);
  expect(taxonomyFilters(emptyTaxonomy, { type: "addTags", values: [long, "a\tb"] }).tags).toEqual([]);
});

it("clears only tags and their warning while keeping the selected project types", () => {
  const state = taxonomyFilters(emptyTaxonomy, { type: "contained", value: true });
  const types = taxonomyFilters(state, { type: "primary", values: ["角色", "开局设定"] });
  const full = taxonomyFilters(types, { type: "addTags", values: Array.from({ length: 13 }, (_, i) => String(i)) });
  expect(taxonomyFilters(full, { type: "clearTags" })).toEqual(types);
});

it("protects a reordered collection through conflict recovery until the author accepts the latest copy", () => {
  const collection = {
    id: "c",
    title: "合集",
    description: "",
    projectIds: ["a", "b"],
    publicProjectCount: 0,
    createdAt: "",
    updatedAt: "",
  };
  const opened = collectionEditor(closedEditor, { type: "open", collection });
  const toggle = { type: "toggle", id: "a" } as const;
  const reordered = collectionEditor(collectionEditor(opened, toggle), toggle);
  const conflict = collectionEditor(reordered, { type: "conflict", status: "ready" });
  expect(conflict.selectedIds).toEqual(["b", "a"]);
  expect(hasCollectionEdits(conflict)).toBe(true);
  const latest = collectionEditor(conflict, { type: "open", collection: { ...collection, title: "新版" } });
  expect(latest.selectedIds).toEqual(["a", "b"]);
  expect(latest.title).toBe("新版");
  expect(hasCollectionEdits(latest)).toBe(false);
});

it("does not acknowledge a stale read or a different working version as the saved draft", () => {
  const receipt = { id: "p", versionId: "v", rowVersion: 5 };
  const item = { project: { id: "p" }, workingVersionId: "v", rowVersion: 4 };
  expect(verifyProjectWrite([item], receipt)).toBe("pending");
  expect(verifyProjectWrite([{ ...item, rowVersion: 5 }], receipt)).toBe("confirmed");
  expect(verifyProjectWrite([{ ...item, rowVersion: 6, workingVersionId: "new" }], receipt)).toBe("superseded");
});

it("keeps a deleted project out of a lagging list response", () => {
  const item = { project: { id: "p" }, workingVersionId: null, rowVersion: 1 };
  const other = { ...item, project: { id: "q" } };
  expect(refreshedProjects([item, other], "p")).toEqual([other]);
});

it("counts a public project's newer draft alongside its review, excluding hidden reviews from that scope", () => {
  const item = {
    project: { publishedVersionId: "published", visibility: "public" },
    workingVersionId: "draft",
    latestSubmission: { status: "checking", versionId: "review", withdrawnAt: null },
  } as const;
  const unpublished = { ...item, project: { ...item.project, publishedVersionId: null } };
  expect(countProjects([item, unpublished], "public")).toMatchObject({ public: 1, hidden: 1, draft: 1, review: 1 });
  expect(countProjects([{ ...item, workingVersionId: "review" }], "all")).toMatchObject({ draft: 0, review: 1 });
});

it("preserves upload order, ignores duplicates within and across picks and keeps changed files", () => {
  const original = { file: { name: "a.json", size: 10, lastModified: 1 } };
  const changed = { file: { ...original.file, lastModified: 2 } };
  const b = { file: { ...original.file, name: "b.json" } };
  expect(mergeRegexSelection([original], [b, original, changed, { file: { ...b.file } }])).toEqual({
    additions: [b, changed],
    duplicates: 2,
  });
});

it("targets the original file when a rule search narrows a paginated selection", () => {
  const files = Array.from({ length: initialRegexView.visibleLimit + 1 }, (_, i) => ({
    file: { name: i + ".json", size: 1, lastModified: 1 },
    entries: [{ scriptName: "rule-" + i }],
  }));
  const last = files.length - 1;
  const opened = regexView(initialRegexView, { type: "toggle" });
  const more = regexView(opened, { type: "more" });
  expect(more.visibleLimit).toBeGreaterThan(last);
  const search = regexView(more, { type: "search", query: " RULE-" + last + " " });
  expect(search.visibleLimit).toBe(initialRegexView.visibleLimit);
  expect(matchingRegexFiles(files, search.query)).toEqual([{ asset: files[last], index: last }]);
  expect(regexView(search, { type: "reset" })).toMatchObject({ expanded: false, query: "" });
});
