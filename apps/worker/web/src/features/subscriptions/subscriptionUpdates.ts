import { hasOwn } from "@workshop/domain";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  api,
  formatUserErrorDetail,
  type ProjectSummary,
  type ReportRequiredError,
  type UserFacingError,
} from "../../api";

type PendingWrite = "stay-visible" | "remove-row";
const EMPTY_WRITES: ReadonlyMap<string, PendingWrite> = new Map();
const EMPTY_ITEMS: ProjectSummary[] = [];

export type Relation = "liked" | "subscribed";
export type ProjectRelations = Pick<
  ReturnType<typeof useSubscribedProjects>,
  "pendingWrites" | "pendingLikes" | "writeRelation"
>;
export type RelationAccount = { id: string; current: () => boolean };

export function useRelationAccount(userId: string | undefined, matches: (() => boolean) | undefined) {
  const active = useRef<RelationAccount | null>(null);
  const account = useMemo(() => {
    if (!userId || !matches) return null;
    const owner: RelationAccount = {
      id: userId,
      current: () => active.current === owner && matches(),
    };
    return owner;
  }, [userId, matches]);
  useLayoutEffect(() => {
    active.current = account;
    return () => {
      active.current = null;
    };
  }, [account]);
  return account;
}

const SUBSCRIPTION_SEEN_STORAGE_PREFIX = "workshop:subscriptions:seen:v1:";

export type SubscriptionTrackable = Pick<ProjectSummary, "id" | "publishedVersionId" | "updatedAt">;

export function subscriptionFingerprint(project: Pick<ProjectSummary, "publishedVersionId" | "updatedAt">): string {
  return project.publishedVersionId || project.updatedAt;
}

function storageKey(userId: string): string {
  return `${SUBSCRIPTION_SEEN_STORAGE_PREFIX}${userId}`;
}

export function readSeenSubscriptionVersions(userId: string): Record<string, string> | null {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") result[key] = value;
    }
    return result;
  } catch {
    return null;
  }
}

export function writeSeenSubscriptionVersions(userId: string, seen: Record<string, string>): void {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(seen));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function reconcileSeenSubscriptionVersions(
  items: readonly SubscriptionTrackable[],
  stored: Record<string, string> | null,
): {
  nextSeen: Record<string, string>;
  updatedIds: Set<string>;
  changed: boolean;
} {
  const nextSeen: Record<string, string> = {};
  const updatedIds = new Set<string>();

  if (stored === null) {
    for (const item of items) {
      nextSeen[item.id] = subscriptionFingerprint(item);
    }
    return { nextSeen, updatedIds, changed: true };
  }

  let changed = false;
  for (const item of items) {
    const current = subscriptionFingerprint(item);
    const seen = hasOwn(stored, item.id) ? stored[item.id] : undefined;
    if (seen !== undefined) {
      nextSeen[item.id] = seen;
      if (seen !== current) updatedIds.add(item.id);
    } else {
      nextSeen[item.id] = current;
      changed = true;
    }
  }

  if (Object.keys(stored).length !== Object.keys(nextSeen).length) {
    changed = true;
  }

  return { nextSeen, updatedIds, changed };
}

type SubscriptionEdit = { project: ProjectSummary; subscribed: boolean };

// A list response may already include the write. Preserve that position, even if
// the write receipt arrives later. Removing and then adding is a new position.
function applySubscription(items: ProjectSummary[], { project, subscribed }: SubscriptionEdit) {
  if (!subscribed) return items.filter((item) => item.id !== project.id);
  return items.some((item) => item.id === project.id) ? items : [project, ...items];
}

// A list can prove the relative order of additions it contains. After a
// removal and a re-add it may contain the old membership under the same ID,
// so keep the whole group together until a fresh read can order it.
export function unrankedAfterRead(
  additions: ReadonlySet<string>,
  items: readonly Pick<ProjectSummary, "id">[],
  edits: readonly { project: Pick<ProjectSummary, "id">; subscribed: boolean }[],
) {
  const remaining = new Set(additions);
  if (!edits.some(({ project, subscribed }) => !subscribed && additions.has(project.id))) {
    for (const item of items) remaining.delete(item.id);
  }
  return remaining;
}

export function useSubscribedProjects(
  account: RelationAccount | null,
  confirmRelation: (id: string, kind: Relation, enabled: boolean) => void,
  viewedProject?: SubscriptionTrackable | null,
) {
  const userId = account?.id;
  const [updatedSubscriptionIds, setUpdatedSubscriptionIds] = useState<Set<string>>(() => new Set());
  const seenRef = useRef<Record<string, string> | null>(null);

  // A mounted subscription page and the catalogue share a read. Only writes confirmed
  // while that read is pending take precedence over entries in its snapshot.
  const scope = useMemo(
    () => ({
      account,
      likes: new Map<string, PendingWrite>(),
      writes: new Map<string, PendingWrite>(),
      pending: null as SubscriptionEdit[] | null,
      unranked: new Set<string>(),
    }),
    [account],
  );
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; items: ProjectSummary[] } | null>(null);
  const items = snapshot?.scope === scope ? snapshot.items : EMPTY_ITEMS;
  const subscribedIds = useMemo(() => new Set(items.map((item) => item.id)), [items]);
  const [read, setRead] = useState<{ scope: typeof scope; error: UserFacingError | null } | null>(null);
  type Pending = { scope: typeof scope; intents: ReadonlyMap<string, PendingWrite> } | null;
  const [writes, setWrites] = useState<Pending>(null);
  const [likes, setLikes] = useState<Pending>(null);
  const readError = read?.scope === scope ? read.error : null;
  const readStatus = read?.scope !== scope ? "loading" : readError ? "failed" : "ready";

  const syncSubscriptionItems = useCallback(
    (items: ProjectSummary[]): void => {
      setSnapshot({ scope, items });
      if (!userId) {
        setUpdatedSubscriptionIds(new Set());
        return;
      }
      const stored = seenRef.current ?? readSeenSubscriptionVersions(userId);
      const { nextSeen, updatedIds, changed } = reconcileSeenSubscriptionVersions(items, stored);
      seenRef.current = nextSeen;
      if (changed) writeSeenSubscriptionVersions(userId, nextSeen);
      setUpdatedSubscriptionIds(updatedIds);
    },
    [scope, userId],
  );

  // PUTs return no timestamp. Recheck ambiguous order once the group settles.
  const takeOrderCheck = useCallback(() => {
    if (scope.writes.size || scope.pending) return false;
    const ambiguous = scope.unranked.size > 1;
    scope.unranked.clear();
    return ambiguous;
  }, [scope]);

  const loadSubscriptions = useCallback(
    async function readList(reportError?: ReportRequiredError, keepVisible = false) {
      if (!scope.account?.current() || scope.pending) return;
      const edits: SubscriptionEdit[] = [];
      scope.pending = edits;
      const current = () => scope.pending === edits && scope.account?.current();
      if (!keepVisible) setRead(null);
      try {
        const { items } = await api.subscriptions();
        if (!current()) return;
        scope.unranked = unrankedAfterRead(scope.unranked, items, edits);
        syncSubscriptionItems(edits.reduce(applySubscription, items));
        setRead({ scope, error: null });
      } catch (reason) {
        if (!current() || keepVisible) return;
        const error = formatUserErrorDetail(reason);
        setRead({ scope, error });
        reportError?.(error);
      } finally {
        if (scope.pending === edits) {
          scope.pending = null;
          if (takeOrderCheck()) void readList(undefined, true);
        }
      }
    },
    [scope, syncSubscriptionItems, takeOrderCheck],
  );

  useEffect(() => {
    seenRef.current = userId ? readSeenSubscriptionVersions(userId) : null;
    setSnapshot(null);
    setUpdatedSubscriptionIds(new Set());
    void loadSubscriptions();
    return () => {
      scope.pending = null;
    };
  }, [scope, userId, loadSubscriptions]);

  const markSubscriptionSeen = useCallback(
    (project: SubscriptionTrackable): void => {
      if (!userId || !account?.current()) return;
      const fp = subscriptionFingerprint(project);
      const currentSeen = seenRef.current ?? readSeenSubscriptionVersions(userId) ?? {};
      if (currentSeen[project.id] !== fp) {
        const nextSeen = { ...currentSeen, [project.id]: fp };
        seenRef.current = nextSeen;
        writeSeenSubscriptionVersions(userId, nextSeen);
      }
      setUpdatedSubscriptionIds((previous) => {
        if (!previous.has(project.id)) return previous;
        const next = new Set(previous);
        next.delete(project.id);
        return next;
      });
    },
    [account, userId],
  );

  const markAllSubscriptionsSeen = useCallback((): void => {
    if (!userId || !account?.current()) return;
    const nextSeen: Record<string, string> = {};
    for (const item of items) {
      nextSeen[item.id] = subscriptionFingerprint(item);
    }
    seenRef.current = nextSeen;
    writeSeenSubscriptionVersions(userId, nextSeen);
    setUpdatedSubscriptionIds(new Set());
  }, [account, items, userId]);

  useEffect(() => {
    if (viewedProject && subscribedIds.has(viewedProject.id)) {
      markSubscriptionSeen(viewedProject);
    }
  }, [viewedProject, subscribedIds, markSubscriptionSeen]);

  const onSubscriptionChange = useCallback(
    (project: ProjectSummary, subscribed: boolean): void => {
      const projectId = project.id;
      const edit = { project, subscribed };
      scope.pending?.push(edit);
      if (!subscribed) scope.unranked.delete(projectId);
      setSnapshot((previous) => ({
        scope,
        items: applySubscription(previous?.scope === scope ? previous.items : EMPTY_ITEMS, edit),
      }));
      if (subscribed) {
        markSubscriptionSeen(project);
      } else {
        if (userId && seenRef.current && hasOwn(seenRef.current, projectId)) {
          const nextSeen = { ...seenRef.current };
          delete nextSeen[projectId];
          seenRef.current = nextSeen;
          writeSeenSubscriptionVersions(userId, nextSeen);
        }
        setUpdatedSubscriptionIds((previous) => {
          if (!previous.has(projectId)) return previous;
          const next = new Set(previous);
          next.delete(projectId);
          return next;
        });
      }
    },
    [markSubscriptionSeen, scope, userId],
  );

  const writeRelation = useCallback(
    async (kind: Relation, project: ProjectSummary, enabled: boolean, hideSubscriptionRow = false) => {
      const id = project.id;
      const subscription = kind === "subscribed";
      const pending = subscription ? scope.writes : scope.likes;
      if (!account?.current() || pending.has(id)) return false;
      // A like must never recreate the list's selection or trigger its order check.
      const publish = () => (subscription ? setWrites : setLikes)({ scope, intents: new Map(pending) });
      pending.set(id, subscription && !enabled && hideSubscriptionRow ? "remove-row" : "stay-visible");
      if (subscription && enabled) scope.unranked.add(id);
      publish();
      try {
        await (subscription ? api.setSubscription : api.setLike)(id, enabled);
        if (!account.current()) return false;
        if (subscription) onSubscriptionChange(project, enabled);
        confirmRelation(id, kind, enabled);
        return true;
      } catch (reason) {
        if (subscription && enabled) scope.unranked.delete(id);
        if (account.current()) throw reason;
        return false;
      } finally {
        pending.delete(id);
        if (account.current()) {
          publish();
          if (subscription && takeOrderCheck()) void loadSubscriptions(undefined, true);
        }
      }
    },
    [account, confirmRelation, scope, onSubscriptionChange, takeOrderCheck, loadSubscriptions],
  );
  const writeSubscription = useCallback(
    (project: ProjectSummary, enabled: boolean, options?: { hideSubscriptionRow?: boolean }) =>
      writeRelation("subscribed", project, enabled, options?.hideSubscriptionRow),
    [writeRelation],
  );

  return {
    items,
    pendingWrites: writes?.scope === scope ? writes.intents : EMPTY_WRITES,
    pendingLikes: likes?.scope === scope ? likes.intents : EMPTY_WRITES,
    writeRelation,
    writeSubscription,
    subscribedIds,
    updatedSubscriptionIds,
    loadSubscriptions,
    readError,
    readStatus,
    markSubscriptionSeen,
    markAllSubscriptionsSeen,
  } as const;
}
