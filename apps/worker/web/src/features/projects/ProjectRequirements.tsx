import type { Requirements } from "@workshop/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, type ProjectSummary } from "../../api";
import { keyedItems } from "../../lib/keyedItems";
import { Markdown } from "../../lib/markdown";
import { DETAIL_SECTION_CLASS } from "./detailStyles";

type Target = Requirements["dependencies"][number];
type Recommended = NonNullable<Requirements["recommended"]>[number];

const MAX_RESOLVED = 50;

/** Collected hard/soft targets, so the whole list resolves in one batch call. */
function projectTargetIds(value: Requirements): string[] {
  const ids = [
    ...value.dependencies,
    ...value.conflicts.map((item) => item.target),
    ...(value.recommended ?? []).map((item) => item.target),
  ]
    .filter((target): target is Extract<Target, { kind: "project" }> => target.kind === "project")
    .map((target) => target.projectId);
  // The batch endpoint caps at 50; excess targets keep their raw ID.
  return [...new Set(ids)].slice(0, MAX_RESOLVED);
}

function useRelatedProjects(value: Requirements) {
  const [projects, setProjects] = useState<Map<string, ProjectSummary>>();
  const signature = projectTargetIds(value).join(",");
  useEffect(() => {
    if (signature === "") return;
    let active = true;
    const requested = signature.split(",");
    api
      .projectsByIds(requested)
      .then((batch) => {
        if (!active) return;
        setProjects(new Map(batch.items.map((item) => [item.id, item])));
      })
      // Missing or hidden projects keep the plain ID; a suggestion must not
      // turn into a page-level error.
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [signature]);
  return projects;
}

export type RelatedNavigation = {
  anchor?: { key: string; top: number };
  onOpen: (project: ProjectSummary, from: { key: string; top: number }) => void;
  onBack?: () => void;
};

export function ProjectRequirements({
  value,
  projectId,
  related,
}: {
  value: Requirements;
  projectId: string;
  related: RelatedNavigation;
}) {
  const projects = useRelatedProjects(value);
  const returnRow = useRef<HTMLSpanElement>(null);
  const restoredScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    const row = returnRow.current;
    const body = row?.closest<HTMLElement>("[data-detail-body]");
    if (!row || !body || !related.anchor) return;
    // Restore the ID immediately. Don't steal focus if the reader moved while names loaded.
    if (restoredScroll.current !== null && document.activeElement !== row) return;
    const target = projects ? (row.querySelector("button") ?? row) : row;
    if (restoredScroll.current === null || body.scrollTop === restoredScroll.current) {
      const bounds = body.getBoundingClientRect();
      const rect = target.getBoundingClientRect();
      const top = Math.max(bounds.top, Math.min(related.anchor.top, bounds.bottom - rect.height));
      body.scrollTop += rect.top - top;
      restoredScroll.current = body.scrollTop;
    }
    target.focus({ preventScroll: true });
  }, [related.anchor, projects]);
  const recommended = value.recommended ?? [];
  const hasHard = Boolean(value.notes.trim()) || value.dependencies.length > 0 || value.conflicts.length > 0;
  if (!hasHard && recommended.length === 0) return null;
  const targetLabel = (target: Target, rowKey: string) => {
    switch (target.kind) {
      case "project": {
        const project = projects?.get(target.projectId);
        const version = target.versionConstraint ? `（版本声明：${target.versionConstraint}）` : "";
        const restore = related.anchor?.key === rowKey;
        if (project?.id === projectId) return `《${project.title}》${version}`;
        return (
          <span ref={restore ? returnRow : undefined} tabIndex={restore ? -1 : undefined}>
            {project ? (
              <button
                type="button"
                className="cursor-pointer rounded-sm text-left text-accent-strong underline decoration-accent/60 underline-offset-4 [overflow-wrap:anywhere] hover:decoration-current focus-visible:outline-2 focus-visible:outline-accent"
                onClick={(event) =>
                  related.onOpen(project, { key: rowKey, top: event.currentTarget.getBoundingClientRect().top })
                }
              >
                《{project.title}》
              </button>
            ) : (
              `站内项目 ${target.projectId}`
            )}
            {version}
          </span>
        );
      }
      case "original-entry": {
        const entryKindLabel = target.entryKind === "worldbook" ? "世界书" : "正则";
        const name = target.name?.trim();
        const key = target.key.trim();
        const label = name && name !== key ? `${name} · ${key}` : name || key;
        return `${entryKindLabel}原版条目 ${label}`;
      }
      case "external":
        return target.text;
    }
  };
  return (
    <>
      {recommended.length > 0 ? (
        <section className={`${DETAIL_SECTION_CLASS} border-sky-400/30 bg-sky-950/25`}>
          <h3 className="m-0 text-base font-semibold text-ink">推荐搭配</h3>
          <ul className="m-0 grid list-none gap-1.5 p-0 text-compact leading-relaxed">
            {keyedItems(recommended).map(({ item, key }: { item: Recommended; key: string }) => (
              <li key={key} className="grid gap-0.5">
                <span>{targetLabel(item.target, `recommended:${key}`)}</span>
                {item.note ? <span className="text-xs text-muted">{item.note}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {hasHard ? (
        <section className={`${DETAIL_SECTION_CLASS} border-warning/30 bg-warning/10`}>
          <h3 className="m-0 text-base font-semibold text-ink">安装前置与冲突说明</h3>
          {value.notes.trim() ? <Markdown text={value.notes} /> : null}
          {value.dependencies.length ? (
            <>
              <h4 className="m-0 text-sm font-semibold text-ink">前置依赖</h4>
              <ul className="m-0 list-disc pl-[1.4em] text-sm leading-relaxed text-ink">
                {keyedItems(value.dependencies).map(({ item: target, key }) => (
                  <li key={key}>{targetLabel(target, `dependency:${key}`)}</li>
                ))}
              </ul>
            </>
          ) : null}
          {value.conflicts.length ? (
            <>
              <h4 className="m-0 text-sm font-semibold text-ink">冲突与覆盖</h4>
              <ul className="m-0 list-disc pl-[1.4em] text-sm leading-relaxed text-ink">
                {keyedItems(value.conflicts).map(({ item, key }) => (
                  <li key={key}>
                    {item.mode === "override" ? "覆盖：" : "冲突："}
                    {targetLabel(item.target, `conflict:${key}`)}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      ) : null}
    </>
  );
}
