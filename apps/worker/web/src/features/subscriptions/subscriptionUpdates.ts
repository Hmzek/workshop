import { hasOwn } from "@workshop/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  formatUserErrorDetail,
  type ProjectSummary,
  type ReportRequiredError,
  type UserFacingError,
} from "../../api";
import { getSessionGeneration } from "../../lib/session";

type PendingWrite = "stay-visible" | "remove-row";
const EMPTY_WRITES: ReadonlyMap<string, PendingWrite> = new Map();
const EMPTY_ITEMS: ProjectSummary[] = [];

export type SubscriptionMutations = {
  pendingWrites: ReadonlyMap<string, PendingWrite>;
  writeSubscription: (
    project: ProjectSummary,
    subscribed: boolean,
    options?: { hideSubscriptionRow?: boolean },
  ) => Promise<boolean>;
};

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

// Both a live list and a late read must put new subscriptions first and keep
// the server's relative order for untouched rows.
function mergeSubscriptions(items: ProjectSummary[], edits: ReadonlyMap<string, ProjectSummary | null>) {
  if (!edits.size) return items;
  const added = [...edits.values()].filter((project) => project !== null).reverse();
  return added.concat(items.filter((item) => !edits.has(item.id)));
}

export function useSubscribedProjects(
  me: { id: string } | null,
  refresh: (id: string) => Promise<void>,
  viewedProject?: SubscriptionTrackable | null,
) {
  const userId = me?.id ?? null;
  const session = getSessionGeneration();
  const [updatedSubscriptionIds, setUpdatedSubscriptionIds] = useState<Set<string>>(() => new Set());
  const seenRef = useRef<Record<string, string> | null>(null);

  // A mounted subscription page and the catalogue share a read. Only writes confirmed
  // while that read is pending take precedence over entries in its snapshot.
  const scope = useMemo(
    () => ({
      userId,
      session,
      writes: new Map<string, PendingWrite>(),
      pending: null as Map<string, ProjectSummary | null> | null,
    }),
    [userId, session],
  );
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; items: ProjectSummary[] } | null>(null);
  const items = snapshot?.scope === scope ? snapshot.items : EMPTY_ITEMS;
  const subscribedIds = useMemo(() => new Set(items.map((item) => item.id)), [items]);
  const [read, setRead] = useState<{ scope: typeof scope; error: UserFacingError | null } | null>(null);
  const [writes, setWrites] = useState<{ scope: typeof scope; intents: ReadonlyMap<string, PendingWrite> } | null>(
    null,
  );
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

  const loadSubscriptions = useCallback(
    async (reportError?: ReportRequiredError) => {
      if (!scope.userId || scope.session !== getSessionGeneration() || scope.pending) return;
      const edits = new Map<string, ProjectSummary | null>();
      scope.pending = edits;
      const current = () => scope.pending === edits && scope.session === getSessionGeneration();
      setRead(null);
      try {
        const { items } = await api.subscriptions();
        if (!current()) return;
        syncSubscriptionItems(mergeSubscriptions(items, edits));
        setRead({ scope, error: null });
      } catch (reason) {
        if (!current()) return;
        const error = formatUserErrorDetail(reason);
        setRead({ scope, error });
        reportError?.(error);
      } finally {
        if (scope.pending === edits) scope.pending = null;
      }
    },
    [scope, syncSubscriptionItems],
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
      if (!userId) return;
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
    [userId],
  );

  const markAllSubscriptionsSeen = useCallback((): void => {
    if (!userId) return;
    const nextSeen: Record<string, string> = {};
    for (const item of items) {
      nextSeen[item.id] = subscriptionFingerprint(item);
    }
    seenRef.current = nextSeen;
    writeSeenSubscriptionVersions(userId, nextSeen);
    setUpdatedSubscriptionIds(new Set());
  }, [items, userId]);

  useEffect(() => {
    if (viewedProject && subscribedIds.has(viewedProject.id)) {
      markSubscriptionSeen(viewedProject);
    }
  }, [viewedProject, subscribedIds, markSubscriptionSeen]);

  const onSubscriptionChange = useCallback(
    (project: ProjectSummary, subscribed: boolean): void => {
      if (session !== getSessionGeneration()) return;
      const projectId = project.id;
      const confirmed = subscribed ? project : null;
      // Re-subscribing during one read moves this project to the newest position.
      scope.pending?.delete(projectId);
      scope.pending?.set(projectId, confirmed);
      const edit = new Map([[projectId, confirmed]]);
      setSnapshot((previous) => ({
        scope,
        items: mergeSubscriptions(previous?.scope === scope ? previous.items : EMPTY_ITEMS, edit),
      }));
      void refresh(projectId);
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
    [markSubscriptionSeen, refresh, scope, session, userId],
  );

  const writeSubscription = useCallback<SubscriptionMutations["writeSubscription"]>(
    async (project, subscribed, { hideSubscriptionRow = false } = {}) => {
      const id = project.id;
      const current = () => session === getSessionGeneration();
      if (!userId || !current() || scope.writes.has(id)) return false;
      // Only the list's own gesture removes its row before confirmation. A detail sheet
      // may still need its list opener for keyboard focus when it closes mid-request.
      scope.writes.set(id, !subscribed && hideSubscriptionRow ? "remove-row" : "stay-visible");
      setWrites({ scope, intents: new Map(scope.writes) });
      try {
        await api.setSubscription(id, subscribed);
        if (!current()) return false;
        onSubscriptionChange(project, subscribed);
        return true;
      } catch (reason) {
        if (current()) throw reason;
        return false;
      } finally {
        scope.writes.delete(id);
        if (current()) setWrites({ scope, intents: new Map(scope.writes) });
      }
    },
    [onSubscriptionChange, scope, session, userId],
  );

  return {
    items,
    pendingWrites: writes?.scope === scope ? writes.intents : EMPTY_WRITES,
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
