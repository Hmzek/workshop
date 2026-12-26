import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  formatUserErrorDetail,
  getSessionGeneration,
  type NotificationItem,
  type UnreadNotificationsByKind,
  type UserFacingError,
} from "../../api";
import { useSessionRequestGuard } from "../../hooks/useSessionRequestGuard";
import {
  applyOptimisticReadAll,
  applyOptimisticReadIds,
  computeBadgeUnreadCount,
  countUnreadForCategory,
  getCategoryKinds,
  mergeNotificationPages,
  mutedDotStorageKey,
  type NotificationCategoryFilter,
  type NotificationCategoryId,
  type NotificationFilter,
  type NotificationRead,
  readAffectsCategory,
  readMutedDotCategories,
  reconcileNotificationPage,
  toggleMutedDotCategory as toggleMutedCategoryList,
  writeMutedDotCategories,
} from "./notificationModel";

const UNREAD_REFRESH_THROTTLE_MS = 5 * 60 * 1000;
const PAGE_LIMIT = 20;

async function persistRead(read: NotificationRead, session: number) {
  if (!("ids" in read)) {
    return api.markNotificationsRead({
      all: true,
      before: read.before,
      ...(read.kinds ? { kinds: [...read.kinds] } : {}),
    });
  }
  const ids = [...read.ids];
  let result: Awaited<ReturnType<typeof api.markNotificationsRead>> | undefined;
  for (let index = 0; index < ids.length; index += 50) {
    if (session !== getSessionGeneration()) return;
    result = await api.markNotificationsRead({ ids: ids.slice(index, index + 50) });
  }
  return result;
}

function useMutedDotPreferences(userId: string | null) {
  const [mutedDotCategories, setMutedDotCategories] = useState<NotificationCategoryId[]>(() =>
    userId ? readMutedDotCategories(userId) : [],
  );

  useEffect(() => {
    setMutedDotCategories(userId ? readMutedDotCategories(userId) : []);
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    const key = mutedDotStorageKey(userId);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === key) {
        setMutedDotCategories(readMutedDotCategories(userId));
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [userId]);

  const toggleMutedDotCategory = useCallback(
    (targetCategory: NotificationCategoryId) => {
      if (!userId) return;
      setMutedDotCategories((current) =>
        writeMutedDotCategories(userId, toggleMutedCategoryList(current, targetCategory)),
      );
    },
    [userId],
  );

  const resetMutedDotCategories = useCallback(() => {
    if (!userId) return;
    setMutedDotCategories(writeMutedDotCategories(userId, []));
  }, [userId]);

  return { mutedDotCategories, toggleMutedDotCategory, resetMutedDotCategories };
}

export function useInboxNotifications({
  me,
  initialUnreadCount,
  initialUnreadByKind,
  policyCompletedSeq = 0,
  open,
}: {
  me: { id: string; banned?: boolean } | null;
  initialUnreadCount: number;
  initialUnreadByKind?: UnreadNotificationsByKind;
  policyCompletedSeq?: number;
  open: boolean;
}) {
  const userId = me && !me.banned ? me.id : null;
  const { mutedDotCategories, toggleMutedDotCategory, resetMutedDotCategories } = useMutedDotPreferences(userId);
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadByKind, setUnreadByKind] = useState<UnreadNotificationsByKind | undefined>(undefined);
  const [filter, setFilter] = useState<NotificationFilter>("all");
  const [category, setCategory] = useState<NotificationCategoryFilter>("all");
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [error, setError] = useState<UserFacingError | null>(null);

  const lastUnreadCheckAtRef = useRef(0);
  const unreadRequest = useSessionRequestGuard();
  const pendingReads = useRef(new Set<NotificationRead>());
  const pageReads = useRef<Set<NotificationRead> | null>(null);
  const listScope = useRef({ filter, category });
  const activitySeqRef = useRef(0);
  const prevUserIdRef = useRef<string | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const refreshUnread = useCallback(
    async (force = false): Promise<void> => {
      if (!userId || pendingReads.current.size) return;
      const now = Date.now();
      if (!force && now - lastUnreadCheckAtRef.current < UNREAD_REFRESH_THROTTLE_MS) return;
      const request = unreadRequest.begin();
      lastUnreadCheckAtRef.current = now;
      try {
        const res = await api.unreadNotifications();
        if (request.isCurrent()) {
          setUnreadCount(res.unreadCount);
          setUnreadByKind(res.unreadByKind);
        }
      } catch {
        // Silent background check; never disrupt browsing.
      }
    },
    [userId, unreadRequest],
  );

  // Sync unread count & dot preferences from /api/v1/me and reset all transient states on sign-out or account switch.
  useEffect(() => {
    if (prevUserIdRef.current !== userId) {
      prevUserIdRef.current = userId;
      pageReads.current = null;
      pendingReads.current.clear();
      unreadRequest.invalidate();
      setItems([]);
      setNextCursor(null);
      setLoading(false);
      setLoadingMore(false);
      setMarkingAll(false);
      setError(null);
      setFilter("all");
      setCategory("all");
    }
    setUnreadCount(userId ? initialUnreadCount : 0);
    setUnreadByKind(userId ? initialUnreadByKind : undefined);
    lastUnreadCheckAtRef.current = userId ? Date.now() : 0;
  }, [userId, initialUnreadCount, initialUnreadByKind, unreadRequest]);

  useEffect(() => {
    if (!userId || policyCompletedSeq <= 0) return;
    void refreshUnread(true);
  }, [userId, policyCompletedSeq, refreshUnread]);

  // Low-frequency visibility/focus check (5 min throttle).
  useEffect(() => {
    if (!userId) return;
    const handleReturn = () => {
      if (document.visibilityState === "visible" && !openRef.current) {
        void refreshUnread(false);
      }
    };
    document.addEventListener("visibilitychange", handleReturn);
    window.addEventListener("focus", handleReturn);
    return () => {
      document.removeEventListener("visibilitychange", handleReturn);
      window.removeEventListener("focus", handleReturn);
    };
  }, [userId, refreshUnread]);

  const loadPage = useCallback(
    async (
      targetFilter: NotificationFilter,
      targetCategory: NotificationCategoryFilter,
      cursor: string | null = null,
      readError: UserFacingError | null = null,
    ): Promise<void> => {
      if (!userId) return;
      const session = getSessionGeneration();
      activitySeqRef.current++;
      const reads = new Set(pendingReads.current);
      pageReads.current = reads;
      // A separate badge check can supersede just the totals while this page is in flight.
      const totals = unreadRequest.begin();
      const current = () => session === getSessionGeneration() && pageReads.current === reads;
      if (cursor) {
        setLoadingMore(true);
      } else {
        // Appending a page keeps pending read receipts in scope. Replacing the list does not.
        listScope.current = { filter: targetFilter, category: targetCategory };
        setLoading(true);
        setLoadingMore(false);
      }
      setError(readError);
      try {
        const res = await api.notifications({
          limit: PAGE_LIMIT,
          cursor,
          unreadOnly: targetFilter === "unread",
          kinds: getCategoryKinds(targetCategory),
        });
        if (!current()) return;
        const incoming = reconcileNotificationPage(res.items, targetFilter, reads);
        setItems((previous) => (cursor ? mergeNotificationPages(previous, incoming) : incoming));
        setNextCursor(res.nextCursor);
        if (!reads.size && totals.isCurrent()) {
          setUnreadCount(res.unreadCount);
          setUnreadByKind(res.unreadByKind);
          lastUnreadCheckAtRef.current = Date.now();
        }
      } catch (reason) {
        if (!current()) return;
        setError(formatUserErrorDetail(reason));
      } finally {
        if (current()) {
          pageReads.current = null;
          setLoading(false);
          setLoadingMore(false);
          if (reads.size && !pendingReads.current.size) void refreshUnread(true);
        }
      }
    },
    [userId, unreadRequest, refreshUnread],
  );

  // Lazy-load page 1 whenever dialog opens, filter changes, or category changes while open.
  useEffect(() => {
    if (!open || !userId) return;
    void loadPage(filter, category, null);
  }, [open, userId, filter, category, loadPage]);

  const commitRead = useCallback(
    async (read: NotificationRead) => {
      const session = getSessionGeneration();
      const scope = listScope.current;
      const sequence = ++activitySeqRef.current;
      const pending = pendingReads.current;
      const concurrent = pending.size > 0 || pageReads.current !== null;
      pending.add(read);
      pageReads.current?.add(read);
      unreadRequest.invalidate();
      let result: Awaited<ReturnType<typeof persistRead>>;
      try {
        result = await persistRead(read, session);
      } catch (reason) {
        if (session !== getSessionGeneration()) return;
        pending.delete(read);
        pageReads.current?.delete(read);
        const active = listScope.current;
        if (openRef.current && readAffectsCategory(read, active.category)) {
          void loadPage(active.filter, active.category, null, scope === active ? formatUserErrorDetail(reason) : null);
        } else void refreshUnread(true);
        return;
      }
      if (!result || session !== getSessionGeneration()) return;
      pending.delete(read);
      if (pending.size) return;
      // A new notification may arrive between a write and a refresh. The last operation
      // to finish checks the totals once, independent of response order.
      if (pageReads.current) return;
      if (concurrent || sequence !== activitySeqRef.current) {
        void refreshUnread(true);
      } else {
        setUnreadCount(result.unreadCount);
        setUnreadByKind(result.unreadByKind);
      }
      if (
        !("ids" in read) &&
        scope === listScope.current &&
        openRef.current &&
        countUnreadForCategory(result.unreadByKind, scope.category, result.unreadCount) > 0
      ) {
        void loadPage(scope.filter, scope.category);
      }
    },
    [unreadRequest, refreshUnread, loadPage],
  );

  const markManyRead = useCallback(
    async (ids: readonly string[]) => {
      if (!userId || !ids.length) return;
      const readAt = new Date().toISOString();
      const candidates = new Set(ids);
      for (const read of pendingReads.current) {
        if ("ids" in read) for (const id of read.ids) candidates.delete(id);
      }
      const optimistic = applyOptimisticReadIds(items, unreadCount, unreadByKind, [...candidates], filter, readAt);
      if (!optimistic.changedIds.length) return;
      setItems(optimistic.items);
      setUnreadCount(optimistic.unreadCount);
      if (optimistic.unreadByKind !== undefined) setUnreadByKind(optimistic.unreadByKind);
      await commitRead({ ids: new Set(optimistic.changedIds), kinds: optimistic.changedKinds, readAt });
    },
    [userId, items, unreadCount, unreadByKind, filter, commitRead],
  );

  const markRead = useCallback((id: string) => markManyRead([id]), [markManyRead]);

  const markAllRead = useCallback(async (): Promise<void> => {
    const scopeUnread = countUnreadForCategory(unreadByKind, category, unreadCount);
    if (!userId || markingAll || loading || scopeUnread <= 0) return;
    const session = getSessionGeneration();
    // Invalidate any in-flight list fetch so stale pages cannot overwrite optimistic read-all state.
    pageReads.current = null;
    listScope.current = { filter, category };
    setLoadingMore(false);
    const before = items[0]?.createdAt ?? new Date().toISOString();
    const readAtIso = new Date().toISOString();
    const categoryKinds = getCategoryKinds(category);
    setMarkingAll(true);
    setError(null);

    const snapshot = applyOptimisticReadAll(items, filter, readAtIso, {
      unreadCount,
      unreadByKind,
      kinds: categoryKinds,
    });
    setItems(snapshot.items);
    setUnreadCount(snapshot.unreadCount);
    if (snapshot.unreadByKind !== undefined) setUnreadByKind(snapshot.unreadByKind);
    if (filter === "unread") setNextCursor(null);

    try {
      await commitRead({ before, kinds: categoryKinds, readAt: readAtIso });
    } finally {
      if (session === getSessionGeneration()) setMarkingAll(false);
    }
  }, [userId, markingAll, loading, unreadCount, unreadByKind, items, filter, category, commitRead]);

  const changeFilter = useCallback(
    (next: NotificationFilter) => {
      if (next === filter) return;
      setItems([]);
      setNextCursor(null);
      setError(null);
      if (openRef.current && userId) setLoading(true);
      setFilter(next);
    },
    [filter, userId],
  );

  const changeCategory = useCallback(
    (next: NotificationCategoryFilter) => {
      if (next === category) return;
      setItems([]);
      setNextCursor(null);
      setError(null);
      if (openRef.current && userId) setLoading(true);
      setCategory(next);
    },
    [category, userId],
  );

  const badgeUnreadCount = useMemo(
    () => computeBadgeUnreadCount(unreadCount, unreadByKind, mutedDotCategories),
    [unreadCount, unreadByKind, mutedDotCategories],
  );

  return {
    unreadCount,
    unreadByKind,
    badgeUnreadCount,
    mutedDotCategories,
    toggleMutedDotCategory,
    resetMutedDotCategories,
    filter,
    setFilter: changeFilter,
    category,
    setCategory: changeCategory,
    items,
    nextCursor,
    loading,
    loadingMore,
    markingAll,
    error,
    reload: () => void loadPage(filter, category, null),
    loadMore: () => {
      if (nextCursor && !loading && !loadingMore) void loadPage(filter, category, nextCursor);
    },
    markRead,
    markManyRead,
    markAllRead,
    refreshUnread,
  };
}
