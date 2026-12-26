import type { ProjectType } from "@workshop/domain";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import type { ProjectPeriod } from "../../api";
import { emptyTaxonomy, type TaxonomyAction, type TaxonomyFilters, taxonomyFilters } from "./taxonomyFilters";

export const SORTS = [
  ["published", "发布时间"],
  ["updated", "最近更新"],
  ["downloads", "下载"],
  ["likes", "点赞"],
] as const;

export type CatalogueSort = (typeof SORTS)[number][0];

export interface CatalogueQuery extends TaxonomyFilters {
  period: ProjectPeriod;
  search: string;
  sort: CatalogueSort;
  author: { id: string; name: string } | null;
  collection: { id: string; title: string } | null;
}

export const defaultCatalogueQuery: CatalogueQuery = {
  ...emptyTaxonomy,
  search: "",
  sort: "published",
  period: "7d",
  author: null,
  collection: null,
};

export interface CatalogueFilters extends CatalogueQuery {
  layout: "cards" | "list";
  compact: boolean;
  hasFilters: boolean;
  setProjectTypes: (values: readonly ProjectType[]) => void;
  setIncludeContained: (value: boolean) => void;
  addTags: (values: readonly string[]) => void;
  toggleTag: (value: string) => void;
  removeTag: (value: string) => void;
  setSearch: (value: string) => void;
  setPeriod: (value: ProjectPeriod) => void;
  setAuthor: (value: { id: string; name: string } | null) => void;
  setCollection: (value: { id: string; title: string } | null) => void;
  setSort: (value: CatalogueSort) => void;
  setLayout: Dispatch<SetStateAction<"cards" | "list">>;
  setCompact: Dispatch<SetStateAction<boolean>>;
  clearFilters: () => void;
}

export function useCatalogueFilters(): CatalogueFilters {
  const [layout, setLayout] = useState<"cards" | "list">(() => {
    try {
      return localStorage.getItem("cw_catalogue_layout") === "list" ? "list" : "cards";
    } catch {
      return "cards";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("cw_catalogue_layout", layout);
    } catch {
      /* Storage may be unavailable in embeds. */
    }
  }, [layout]);
  const [compact, setCompact] = useState<boolean>(() => {
    try {
      return localStorage.getItem("cw_catalogue_compact") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("cw_catalogue_compact", compact ? "1" : "0");
    } catch {
      /* Storage may be unavailable in embeds. */
    }
  }, [compact]);
  const [query, setQuery] = useState(defaultCatalogueQuery);
  const { search, projectTypes, includeContained, tags, author, collection } = query;
  const hasFilters = Boolean(
    search.trim() || projectTypes.length || includeContained || author || collection || tags.length,
  );

  function dispatch(action: TaxonomyAction) {
    setQuery((current) => ({ ...current, ...taxonomyFilters(current, action) }));
  }

  return {
    ...query,
    setSearch: (search) => setQuery((current) => ({ ...current, search })),
    setPeriod: (period) => setQuery((current) => ({ ...current, period })),
    setSort: (sort) => setQuery((current) => ({ ...current, sort })),
    setAuthor: (author) =>
      setQuery((current) => ({ ...current, author, collection: author ? null : current.collection })),
    setCollection: (collection) =>
      setQuery((current) => ({ ...current, collection, author: collection ? null : current.author })),
    clearFilters: () => setQuery(({ sort, period }) => ({ ...defaultCatalogueQuery, sort, period })),
    setProjectTypes: (values: readonly ProjectType[]) => dispatch({ type: "primary", values }),
    setIncludeContained: (value: boolean) => dispatch({ type: "contained", value }),
    addTags: (values: readonly string[]) => dispatch({ type: "addTags", values }),
    toggleTag: (value: string) => dispatch({ type: "toggleTag", value }),
    removeTag: (value: string) => dispatch({ type: "removeTag", value }),
    layout,
    setLayout,
    compact,
    setCompact,
    hasFilters,
  };
}
