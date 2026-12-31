import { DEFAULT_NEW_WINDOW_DAYS } from "@workshop/domain";
import { z } from "zod";
import { sha256Hex } from "./identity";

export const PUBLIC_PROJECT = `
  p.visibility = 'public'
  AND p.published_version_id IS NOT NULL
  AND p.deleted_at IS NULL
`;

export const recommendationProgress = z.object({
  snapshot: z.union([z.number().int().nonnegative(), z.string().length(64)]),
  regular: z.number().int().nonnegative(),
  fresh: z.number().int().nonnegative(),
  balance: z.number().int(),
  pendingAfter: z.string().optional(),
});
export type RecommendationProgress = z.infer<typeof recommendationProgress>;

const REGULAR_PER_NEW = 4;
const RETAIN = 48;

// Fixed scales keep scores comparable across filters. Unlikes cannot turn a
// logarithm into NULL. Recent windows blend short bursts and sustained demand.
function popularity(column: string, ceiling: number) {
  return `ln(1 + min(${ceiling}, max(0, p.${column}))) / ${Math.log1p(ceiling)}`;
}

function recent(metric: "downloads" | "likes", ceiling: number) {
  return `(0.6 * ${popularity(`${metric}_7d`, ceiling)} + 0.4 * ${popularity(`${metric}_30d`, ceiling)})`;
}

// Store the natural score order before applying the new-work rule. A filter
// changes the number of regular works ahead of each protected work.
const ranking = `WITH clock AS (SELECT julianday(?) AS today),
    scored AS (
      SELECT p.id,
        CAST(round(10000 * (
          25 * ${recent("downloads", 1000)}
          + 20 * ${recent("likes", 100)}
          + 15 * ${popularity("likes_count", 1000)}
          + 10 * ${popularity("downloads_count", 10000)}
          + 15 * coalesce(exp(-${Math.LN2} * max(0, today - julianday(p.published_at)) / 7), 0)
          + CASE WHEN p.published_updated_at > p.published_at
                 THEN 15 * coalesce(exp(-${Math.LN2} * max(0, today - julianday(p.published_updated_at)) / 7), 0)
                 ELSE 0 END
        )) AS INTEGER) AS sort_val,
        CASE WHEN p.archived_at IS NULL AND today - julianday(p.published_at) BETWEEN 0 AND ${DEFAULT_NEW_WINDOW_DAYS}
          AND NOT EXISTS (
            SELECT 1 FROM recommendation_batch_eligibility e
            JOIN recommendation_batch_activations a ON a.batch_id = e.batch_id
            WHERE e.project_id = p.id AND a.activated_at <= ?
          ) THEN 1 ELSE 0 END AS fresh
        FROM projects p CROSS JOIN clock WHERE ${PUBLIC_PROJECT}
    ), ordered AS (
      SELECT id, fresh, row_number() OVER (ORDER BY sort_val DESC, id DESC) - 1 AS pos FROM scored
    )
    SELECT pos / 500 AS part, json_group_array(json_array(id, fresh) ORDER BY pos) AS items
    FROM ordered GROUP BY part`;

export async function refreshCatalogRanking(db: D1Database, timestamp: number) {
  const at = new Date(timestamp).toISOString();
  // A retry cannot replace a published generation. Keep prior generations for
  // readers paging across a refresh. A failed batch rolls back pruning too.
  const results = await db.batch([
    db
      .prepare(`INSERT INTO catalog_rank_snapshots (generation, part, items)
        SELECT ?, part, items FROM (${ranking})
        WHERE NOT EXISTS (SELECT 1 FROM catalog_rank_snapshots WHERE generation = ?)`)
      .bind(timestamp, at, at, timestamp),
    db
      .prepare("INSERT OR IGNORE INTO catalog_rank_snapshots (generation, part, items) VALUES (?,0,'[]')")
      .bind(timestamp),
    db.prepare(`DELETE FROM catalog_rank_snapshots WHERE generation < (
      SELECT generation FROM catalog_rank_snapshots WHERE part = 0
      ORDER BY generation DESC LIMIT 1 OFFSET ${RETAIN - 1})`),
  ]);
  return {
    rows_read: results.reduce((sum, result) => sum + result.meta.rows_read, 0),
    rows_written: results.reduce((sum, result) => sum + result.meta.rows_written, 0),
  };
}

type Chunk = { generation: number; items: string; changed: number };
type Entry = [id: string, fresh: number];

export class ExpiredRanking extends Error {}

export async function readCatalogRanking(
  db: D1Database,
  asOf: string,
  progress: RecommendationProgress | null,
  matches: D1PreparedStatement,
  filtered: boolean,
  meta: { rows_read: number },
) {
  const pinned = typeof progress?.snapshot === "number" ? progress.snapshot : null;
  const statement =
    db.prepare(`SELECT generation, items, changed OR generation < (SELECT max(generation) FROM catalog_rank_snapshots) AS changed FROM catalog_rank_snapshots
    WHERE generation = ${pinned != null ? "?" : "(SELECT max(generation) FROM catalog_rank_snapshots)"} ORDER BY part`);
  const query = pinned != null ? statement.bind(pinned) : statement;
  const [snapshot, current] = filtered ? await db.batch([query, matches]) : [await query.all()];
  meta.rows_read += snapshot!.meta.rows_read;
  let chunks = snapshot!.results as Chunk[];
  const generation = chunks[0]?.generation ?? null;
  if (!chunks.length) {
    if (pinned != null) throw new ExpiredRanking();
    // Cold start before the first successful cron. No writes on a public GET.
    const live = await db.prepare(ranking).bind(asOf, asOf).all<Chunk>();
    meta.rows_read += live.meta.rows_read;
    chunks = live.results;
  }
  // Before the first scheduled build, a digest prevents resuming an old
  // position in a different order when scores change or the first build lands.
  const digest =
    generation === null || typeof progress?.snapshot === "string"
      ? await sha256Hex(chunks.map((row) => row.items).join("\n"))
      : null;
  if (typeof progress?.snapshot === "string" && digest !== progress.snapshot) throw new ExpiredRanking();
  const snapshotId = generation ?? digest!;
  const entries: Entry[] = chunks.flatMap((row) => JSON.parse(row.items) as Entry[]);
  const selection = current ?? (chunks[0]?.changed ? await matches.all() : null);
  if (!selection) return { generation: snapshotId, entries, matched: null };
  meta.rows_read += selection.meta.rows_read;
  const matched = new Set((selection.results as { id: string }[]).map((row) => row.id));
  return { generation: snapshotId, entries, matched };
}

// Positions refer to the original unfiltered order, so removing a previously
// served work cannot shift the next page past an unseen one.
function candidates(entries: Entry[], matched: Set<string> | null, next: RecommendationProgress) {
  const regular: number[] = [];
  const fresh: number[] = [];
  for (const [index, [id, protectedWork]] of entries.entries()) {
    if (matched && !matched.delete(id)) continue;
    if (protectedWork) {
      if (index >= next.fresh) fresh.push(index);
    } else if (index >= next.regular) regular.push(index);
  }
  return { regular, fresh };
}

export function recommendPage(
  ranking: Awaited<ReturnType<typeof readCatalogRanking>>,
  previous: RecommendationProgress | null,
  limit: number,
) {
  const { entries, generation, matched } = ranking;
  const total = matched?.size ?? entries.length;
  const next: RecommendationProgress = previous
    ? { ...previous, snapshot: generation }
    : { snapshot: generation, regular: 0, fresh: 0, balance: 0 };
  const { regular, fresh } = candidates(entries, matched, next);
  const ids: string[] = [];
  let i = 0,
    j = 0;
  while (ids.length < limit && (i < regular.length || j < fresh.length)) {
    const r = regular[i];
    const f = fresh[j];
    // Promote only when a work would otherwise miss its cumulative slot.
    if (f !== undefined && (r === undefined || f < r || next.balance >= REGULAR_PER_NEW)) {
      ids.push(entries[f]![0]);
      next.fresh = f + 1;
      next.balance -= REGULAR_PER_NEW;
      j++;
    } else {
      ids.push(entries[r!]![0]);
      next.regular = r! + 1;
      next.balance++;
      i++;
    }
  }
  // Projects published after the snapshot are searchable immediately. They
  // join the scored order at the next refresh.
  const pending = matched ? [...matched].filter((id) => !next.pendingAfter || id > next.pendingAfter).sort() : [];
  const tail = pending.slice(0, limit - ids.length);
  if (tail.length) next.pendingAfter = tail.at(-1)!;
  const more = i < regular.length || j < fresh.length || pending.length > tail.length;
  return { ids: ids.concat(tail), total, next: more ? next : null };
}
