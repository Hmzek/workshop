import { Search, X } from "lucide-react";
import { useRef } from "react";
import { Button } from "../../components/ui/button";
import type { InstalledFilterKey, InstalledSortKey } from "./installedStats";

const FILTER_OPTIONS: ReadonlyArray<{ key: InstalledFilterKey; label: string; alwaysShow?: boolean }> = [
  { key: "all", label: "全部", alwaysShow: true },
  { key: "updates", label: "有更新", alwaysShow: true },
  { key: "local-changed", label: "本地已改" },
  { key: "legacy", label: "旧版格式" },
  { key: "disabled", label: "已全部停用" },
];

export function InstalledListControls({
  query,
  onQueryChange,
  resultCount,
  filter,
  sort,
  counts,
  hasTokenStats,
  onFilterChange,
  onSortChange,
}: {
  query: string;
  onQueryChange: (next: string) => void;
  resultCount: number;
  filter: InstalledFilterKey;
  sort: InstalledSortKey;
  counts: Record<InstalledFilterKey, number>;
  hasTokenStats: boolean;
  onFilterChange: (next: InstalledFilterKey) => void;
  onSortChange: (next: InstalledSortKey) => void;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  const visibleFilters = FILTER_OPTIONS.filter(
    (option) => option.alwaysShow || counts[option.key] > 0 || filter === option.key,
  );

  return (
    <section className="flex flex-wrap items-center gap-2.5 max-[340px]:px-2" aria-label="已安装列表筛选与排序">
      <div className="flex min-w-0 basis-full items-center rounded-lg border border-border bg-bg focus-within:border-accent min-[540px]:flex-1">
        <Search aria-hidden="true" className="ml-3 size-4 shrink-0 text-muted" />
        <input
          ref={searchRef}
          type="search"
          aria-label="搜索已安装模组"
          placeholder="搜索模组、世界书或角色卡"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          className="min-h-10 min-w-0 flex-1 bg-transparent px-2 text-sm text-ink outline-none placeholder:text-dim pointer-coarse:min-h-11 pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden"
        />
        {query && (
          <button
            type="button"
            aria-label="清空搜索"
            className="grid size-10 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:size-11"
            onClick={() => {
              onQueryChange("");
              searchRef.current?.focus();
            }}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        )}
      </div>
      <span role="status" className="text-xs whitespace-nowrap text-muted tabular-nums">
        共 {resultCount} 项
      </span>
      <label className="ml-auto flex min-w-0 items-center gap-2 text-xs text-muted">
        <span className="shrink-0">排序</span>
        <select
          aria-label="已安装模组排序方式"
          value={sort}
          onChange={(event) => onSortChange(event.target.value as InstalledSortKey)}
          className="h-8 min-w-0 rounded-md border border-border bg-surface px-2.5 text-xs pointer-coarse:text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <option value="default">默认（待更新优先）</option>
          {hasTokenStats ? <option value="constant-desc">常态占用从高到低</option> : null}
          {hasTokenStats ? <option value="total-desc">最高占用从高到低</option> : null}
          <option value="entries-desc">世界书条目数从多到少</option>
        </select>
      </label>
      <fieldset
        className="m-0 flex min-w-0 basis-full flex-wrap items-center gap-1.5 border-0 p-0"
        aria-label="状态筛选"
      >
        {visibleFilters.map((option) => (
          <Button
            key={option.key}
            className="max-[340px]:px-2"
            type="button"
            size="sm"
            variant={filter === option.key ? "default" : "secondary"}
            aria-pressed={filter === option.key}
            onClick={() => onFilterChange(option.key)}
          >
            {option.label}（{counts[option.key]}）
          </Button>
        ))}
      </fieldset>
    </section>
  );
}
