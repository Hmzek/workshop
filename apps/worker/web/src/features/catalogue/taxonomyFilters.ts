import {
  DISALLOWED_TAG_CHARACTERS,
  MAX_SELECTED_TAGS,
  MAX_TAG_LENGTH,
  PRESET_TAG_GROUPS,
  PROJECT_TYPES,
  type ProjectType,
} from "@workshop/domain";

export type TaxonomyFilters = {
  projectTypes: ProjectType[];
  includeContained: boolean;
  tags: string[];
  tagLimitMessage: string | null;
};

type TaxonomyAction =
  | { type: "primary"; values: readonly ProjectType[] }
  | { type: "contained"; value: boolean }
  | { type: "addTags"; values: readonly string[] }
  | { type: "toggleTag"; value: string }
  | { type: "removeTag"; value: string }
  | { type: "clearTags" }
  | { type: "clear" };

export const emptyTaxonomy: TaxonomyFilters = {
  projectTypes: [],
  includeContained: false,
  tags: [],
  tagLimitMessage: null,
};

export function planTagPrune(tags: readonly string[], nextTypes: readonly ProjectType[]) {
  if (!nextTypes.length || !tags.length) return null;
  const nextSet = new Set(nextTypes);
  const removed = tags.filter((tag) => {
    const groups = PRESET_TAG_GROUPS.filter((group) => group.tags.includes(tag));
    return (
      groups.length > 0 &&
      groups.every((group) => group.projectTypes.length > 0 && !group.projectTypes.some((type) => nextSet.has(type)))
    );
  });
  if (!removed.length) return null;
  const names = removed
    .slice(0, 2)
    .map((tag) => `「${tag}」`)
    .join("");
  const message =
    removed.length > 2
      ? `分类已切换，已移除${names}等 ${removed.length} 个不适用的标签。`
      : `分类已切换，已移除不适用的标签${names}。`;
  return { removed, message };
}

export function planTagAddition(tags: readonly string[], values: readonly string[]) {
  const accepted: string[] = [];
  const remaining: string[] = [];
  const seen = new Set(tags);
  let error: string | null = null;
  for (const raw of values) {
    const tag = raw.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    const length = Array.from(tag).length;
    if (length > MAX_TAG_LENGTH) {
      error ??= `单个标签最多 ${MAX_TAG_LENGTH} 个字符，当前 ${length} 个。`;
    } else if (DISALLOWED_TAG_CHARACTERS.test(tag)) {
      error ??= "标签包含制表符等无效字符，请删除后重试。";
    } else if (tags.length + accepted.length < MAX_SELECTED_TAGS) {
      accepted.push(tag);
      continue;
    }
    remaining.push(tag);
  }
  const message = error ?? (remaining.length ? `超出上限 ${remaining.length} 个，请先移除已选标签。` : null);
  return { accepted, remaining, message };
}

export function taxonomyFilters(state: TaxonomyFilters, action: TaxonomyAction): TaxonomyFilters {
  if (action.type === "clear") return emptyTaxonomy;
  if (action.type === "clearTags") return { ...state, tags: [], tagLimitMessage: null };
  if (action.type === "primary") {
    const normalized = PROJECT_TYPES.filter((type) => action.values.includes(type));
    return { ...state, projectTypes: state.includeContained ? normalized : normalized.slice(0, 1) };
  }
  if (action.type === "contained") {
    return {
      ...state,
      includeContained: action.value,
      projectTypes: action.value ? state.projectTypes : state.projectTypes.slice(0, 1),
    };
  }
  if (action.type === "removeTag" || (action.type === "toggleTag" && state.tags.includes(action.value.trim()))) {
    return { ...state, tags: state.tags.filter((tag) => tag !== action.value.trim()), tagLimitMessage: null };
  }
  const values = action.type === "addTags" ? action.values : [action.value];
  const { accepted, message } = planTagAddition(state.tags, values);
  return {
    ...state,
    tags: accepted.length ? [...state.tags, ...accepted] : state.tags,
    tagLimitMessage: message,
  };
}
