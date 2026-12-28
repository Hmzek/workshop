import type { WorldbookManagerEntrySummary, WorldbookManagerSnapshot } from "@workshop/contracts";
import {
  buildWorldbookTree,
  evaluateWorldbookToggleImpact,
  findIndentAttachWarnings,
  type WorldbookTreeMode,
  type WorldbookTreeNode,
} from "@workshop/domain/worldbook-tree";
import { BookOpen, RefreshCcw, RotateCcw, Save } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatUserErrorDetail, type UserFacingError } from "../../api";
import { Button } from "../../components/ui/button";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { useReportDirtyState } from "../../hooks/useReportDirtyState";
import type { WorldbookBridge } from "../../lib/worldbook-bridge";
import { knownWorldbookNames, whitespaceLabels } from "../../lib/worldbookNames";
import type { HostWorldbooks } from "../installed/scanScope";
import { useWorldbookSnapshot } from "./useWorldbookSnapshot";
import { WorldbookEntryInspector } from "./WorldbookEntryInspector";
import { WorldbookFilterBar } from "./WorldbookFilterBar";
import { type PendingImpactModalState, WorldbookImpactDialog } from "./WorldbookImpactDialog";
import { WorldbookScopeSection, WorldbookStatusBanners } from "./WorldbookScopeSection";
import { WorldbookTreeBranch } from "./WorldbookTreeBranch";
import {
  applyPendingWorldbookToggles,
  applyWorldbookToggleResultToLocalState,
  buildParsedWorldbookEntryMap,
  buildWorldbookLinkedSuggestions,
  buildWorldbookRelationCountMap,
  buildWorldbookTogglePayload,
  collectAllTreeNodeIds,
  collectSubtreeEntryKeys,
  countHiddenWorldbookEntries,
  filterWorldbookEntries,
  findMultiCoreEntriesFromParsed,
  findNewlyBrokenIndentWarnings,
  mergeWorldbookLinkedSuggestions,
  reconcilePendingAfterSnapshotRefresh,
  reconcilePendingToggle,
  resolveEffectiveWorldbooks,
  toggleSaveFeedback,
  trackToggleWrite,
  uniqueToggleTargets,
  type WorldbookOriginFilter,
  type WorldbookStatusFilter,
  worldbookEntryKey,
} from "./worldbookManagerModel";

export interface WorldbookInitialProjectFilter {
  projectId?: string;
  projectTitle?: string;
  worldbook?: string | null;
  origin?: WorldbookOriginFilter;
  search?: string;
  nonce: number;
}

export function WorldbookTreeTab({
  bridge,
  worldbooks,
  projectTitleMap,
  initialProjectFilter,
  onClearInitialProjectFilter,
  isMobile,
  onDirtyChange,
  onHostMutated,
}: {
  bridge: WorldbookBridge | null;
  worldbooks: HostWorldbooks | null | undefined;
  projectTitleMap: ReadonlyMap<string, string>;
  initialProjectFilter: WorldbookInitialProjectFilter | null;
  onClearInitialProjectFilter: () => void;
  isMobile: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onHostMutated: () => void;
}) {
  const confirm = useConfirm();
  const { snapshot, effectiveBindings, replaceSnapshot, requireVerification, verifyTargets } = useWorldbookSnapshot(
    bridge,
    worldbooks,
  );
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = loading || saving || !bridge;
  const [error, setError] = useState<UserFacingError | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  const availableBooks = useMemo(() => knownWorldbookNames(effectiveBindings).sort(), [effectiveBindings]);
  // An open tree can outlive a migration. Label its entries against both
  // catalogues without moving any pending edit to the new book.
  const bookLabels = useMemo(() => {
    const loaded = snapshot?.books.map((book) => book.name) ?? [];
    const current = snapshot ? knownWorldbookNames(worldbooks) : [];
    return whitespaceLabels([...availableBooks, ...loaded, ...current]);
  }, [availableBooks, snapshot, worldbooks]);
  const effectiveBooks = useMemo(() => resolveEffectiveWorldbooks(effectiveBindings), [effectiveBindings]);

  // The picker describes the next read. Changing it never moves a pending
  // edit to another book. An empty current binding must stay empty.
  const [selection, setSelection] = useState<string[] | null>(null);
  const selectedBooks = useMemo(() => {
    if (selection === null) return effectiveBooks;
    const available = new Set(availableBooks);
    return selection.filter((name) => available.has(name));
  }, [selection, availableBooks, effectiveBooks]);
  const differentScope = useMemo(() => {
    if (!snapshot?.books.length) return false;
    const selected = new Set(selectedBooks);
    return snapshot.books.length !== selected.size || snapshot.books.some(({ name }) => !selected.has(name));
  }, [selectedBooks, snapshot]);

  const [treeMode, setTreeMode] = useState<WorldbookTreeMode>("merged");
  const [search, setSearch] = useState("");
  const [originFilter, setOriginFilter] = useState<WorldbookOriginFilter>("all");
  const [statusFilter, setStatusFilter] = useState<WorldbookStatusFilter>("all");
  const [projectFilter, setProjectFilter] = useState<{ id: string; title?: string } | null>(null);
  const [showInternalAndControl, setShowInternalAndControl] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [pending, setPending] = useState<Map<string, boolean>>(() => new Map());
  const [selectedEntryRef, setSelectedEntryRef] = useState<{ bookName: string; uid: number } | null>(null);
  const [impactModal, setImpactModal] = useState<PendingImpactModalState | null>(null);
  const [checkedSuggestions, setCheckedSuggestions] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!bridge) setImpactModal(null);
  }, [bridge]);

  const loadSeqRef = useRef(0);
  const pendingCountRef = useRef(0);
  pendingCountRef.current = pending.size;

  useReportDirtyState(pending.size > 0, onDirtyChange);

  const confirmDiscardPending = useCallback(async (): Promise<boolean> => {
    const count = pendingCountRef.current;
    if (count === 0) return true;
    return confirm({
      title: "放弃未保存的世界书改动？",
      description: `当前有 ${count} 项世界书开关改动尚未保存。重新加载将清空这些未保存改动。`,
      confirmLabel: "放弃改动并加载",
      cancelLabel: "继续编辑",
      tone: "danger",
    });
  }, [confirm]);

  const loadSnapshot = useCallback(
    async (booksToLoad: string[], intent: "refresh" | "jump" = "refresh") => {
      if (!bridge) return;
      if (booksToLoad.length === 0) {
        setError({ message: "请至少勾选一本世界书再加载。", detail: null });
        return;
      }
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      setSaveNotice(null);
      const replaceTree = (next: WorldbookManagerSnapshot | null) => {
        replaceSnapshot(next);
        setPending(new Map());
        setSelectedEntryRef(null);
        setImpactModal(null);
      };
      // A failed jump must not leave the previous book editable under the
      // new selection. The user has already agreed to discard pending edits.
      if (intent === "jump") replaceTree(null);
      try {
        const next = await bridge.snapshotWorldbooks(booksToLoad);
        if (seq !== loadSeqRef.current) return;
        replaceTree(next);
        if (!next.books.length && !next.failures.length) {
          setSelection([]);
          setError({ message: "所选世界书已不可用，请重新选择或回到工坊模组重新扫描。", detail: null });
        }
        const built = buildWorldbookTree(next.entries, {
          mode: treeMode,
          hideInternal: !showInternalAndControl,
          hideControl: !showInternalAndControl,
        });
        setExpandedIds(new Set(collectAllTreeNodeIds(built.roots, 0)));
      } catch (reason) {
        if (seq !== loadSeqRef.current) return;
        setError(formatUserErrorDetail(reason));
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    },
    [bridge, replaceSnapshot, showInternalAndControl, treeMode],
  );

  const handleRequestLoad = useCallback(
    async (booksToLoad: string[]) => {
      if (!(await confirmDiscardPending())) return;
      await loadSnapshot(booksToLoad);
    },
    [confirmDiscardPending, loadSnapshot],
  );

  // Consume explicit jump from "已安装 -> 查看条目".
  const handledFilterNonce = useRef<number | null>(null);
  useEffect(() => {
    if (busy || !initialProjectFilter || initialProjectFilter.nonce === handledFilterNonce.current) return;
    handledFilterNonce.current = initialProjectFilter.nonce;
    const filterToApply = initialProjectFilter;
    onClearInitialProjectFilter();
    // A prior snapshot cannot tell us whether a newly installed book exists.
    // Only the host can resolve the exact name requested by the clicked row.
    const targetBooks = filterToApply.worldbook
      ? [filterToApply.worldbook]
      : effectiveBooks.length > 0
        ? effectiveBooks
        : availableBooks.slice(0, 1);

    void (async () => {
      if (targetBooks.length > 0 && !(await confirmDiscardPending())) return;
      setProjectFilter(
        filterToApply.projectId ? { id: filterToApply.projectId, title: filterToApply.projectTitle } : null,
      );
      setOriginFilter(filterToApply.origin ?? "all");
      setStatusFilter("all");
      setSearch(filterToApply.search ?? "");
      if (targetBooks.length > 0) {
        setSelection(targetBooks);
        await loadSnapshot(targetBooks, "jump");
      }
    })();
  }, [
    availableBooks,
    busy,
    confirmDiscardPending,
    effectiveBooks,
    initialProjectFilter,
    loadSnapshot,
    onClearInitialProjectFilter,
  ]);

  const baseEntries = snapshot?.entries ?? [];
  const targets = useMemo(() => uniqueToggleTargets(baseEntries), [baseEntries]);
  const baseEntriesRef = useRef(baseEntries);
  baseEntriesRef.current = baseEntries;

  // Precompute entry name parsing, relation counts, and hidden counts once per snapshot (independent of pending toggles).
  const parsedMap = useMemo(() => buildParsedWorldbookEntryMap(baseEntries), [baseEntries]);
  const relationCountMap = useMemo(() => buildWorldbookRelationCountMap(baseEntries), [baseEntries]);
  const fullHiddenCounts = useMemo(() => countHiddenWorldbookEntries(baseEntries, parsedMap), [baseEntries, parsedMap]);

  const pendingChanges = useMemo(
    () => (pending.size ? buildWorldbookTogglePayload(baseEntries, pending) : []),
    [baseEntries, pending],
  );
  // The picker can already point at a different book. Name the actual pending targets.
  const pendingBooks = [...new Set(pendingChanges.map((change) => change.bookName))];
  const effectiveEntries = useMemo(() => applyPendingWorldbookToggles(baseEntries, pending), [baseEntries, pending]);
  const filteredEntries = useMemo(
    () =>
      filterWorldbookEntries(
        effectiveEntries,
        {
          search,
          origin: originFilter,
          status: statusFilter,
          projectId: projectFilter?.id ?? null,
          showInternalAndControl,
        },
        parsedMap,
      ),
    [effectiveEntries, search, originFilter, statusFilter, projectFilter, showInternalAndControl, parsedMap],
  );
  const tree = useMemo(
    () =>
      buildWorldbookTree(filteredEntries, {
        mode: treeMode,
        hideInternal: !showInternalAndControl,
        hideControl: !showInternalAndControl,
      }),
    [filteredEntries, treeMode, showInternalAndControl],
  );

  const multiCoreWarnings = useMemo(
    () => findMultiCoreEntriesFromParsed(effectiveEntries, parsedMap),
    [effectiveEntries, parsedMap],
  );
  const indentWarnings = useMemo(() => findIndentAttachWarnings(effectiveEntries), [effectiveEntries]);
  const selectedEntry = useMemo(() => {
    if (!selectedEntryRef) return null;
    return (
      effectiveEntries.find(
        (item) => item.bookName === selectedEntryRef.bookName && item.uid === selectedEntryRef.uid,
      ) ?? null
    );
  }, [effectiveEntries, selectedEntryRef]);

  const hasActiveSearchOrProject = Boolean(search.trim() || projectFilter);
  const showBookBadge =
    treeMode === "merged" &&
    Boolean(
      snapshot &&
        (differentScope || snapshot.books.length > 1 || snapshot.books.some((book) => bookLabels.ambiguous(book.name))),
    );
  const selectedEntryKey = selectedEntryRef ? worldbookEntryKey(selectedEntryRef.bookName, selectedEntryRef.uid) : null;

  function toggleBookChoice(name: string) {
    setSelection(
      selectedBooks.includes(name) ? selectedBooks.filter((item) => item !== name) : [...selectedBooks, name].sort(),
    );
  }

  const handleToggleEntry = useCallback((entry: WorldbookManagerEntrySummary, enabled: boolean) => {
    setSaveNotice(null);
    setPending((prev) =>
      reconcilePendingToggle(baseEntriesRef.current, prev, [{ bookName: entry.bookName, uid: entry.uid, enabled }]),
    );
  }, []);

  const handleToggleBranch = useCallback((node: WorldbookTreeNode, enabled: boolean) => {
    setSaveNotice(null);
    const keys = collectSubtreeEntryKeys(node);
    setPending((prev) =>
      reconcilePendingToggle(
        baseEntriesRef.current,
        prev,
        keys.map((item) => ({ ...item, enabled })),
      ),
    );
  }, []);

  const handleToggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleSelectEntry = useCallback((entry: WorldbookManagerEntrySummary) => {
    setSelectedEntryRef({ bookName: entry.bookName, uid: entry.uid });
  }, []);

  const switchTreeMode = useCallback(
    (nextMode: WorldbookTreeMode) => {
      setTreeMode(nextMode);
      const rebuilt = buildWorldbookTree(filteredEntries, {
        mode: nextMode,
        hideInternal: !showInternalAndControl,
        hideControl: !showInternalAndControl,
      });
      setExpandedIds(new Set(collectAllTreeNodeIds(rebuilt.roots, 0)));
    },
    [filteredEntries, showInternalAndControl],
  );

  async function commitChanges(effectivePending: ReadonlyMap<string, boolean>): Promise<void> {
    const changes = buildWorldbookTogglePayload(baseEntries, effectivePending);
    if (changes.length === 0 || busy) return;
    const seq = ++loadSeqRef.current;
    setSaving(true);
    setError(null);
    try {
      const blocked = verifyTargets && (await verifyTargets(changes, effectivePending));
      if (blocked) {
        setPending(blocked.pending);
        setError(blocked.error);
        setImpactModal(null);
        return;
      }
      setSaveNotice(null);
      const result = await trackToggleWrite(bridge.toggleWorldbooks(changes), onHostMutated);
      const reconciled = applyWorldbookToggleResultToLocalState(snapshot, effectivePending, result);
      if (seq === loadSeqRef.current) {
        const feedback = toggleSaveFeedback(result, undefined, bookLabels);
        setSaveNotice(feedback.notice);
        setError(feedback.error);
        requireVerification(reconciled.nextSnapshot);
        setPending(reconciled.nextPending);
      }
      setImpactModal(null);
      const loadedBooks = snapshot?.books.map((book) => book.name) ?? selectedBooks;
      if (loadedBooks.length > 0) {
        try {
          const refreshed = await bridge.snapshotWorldbooks(loadedBooks);
          if (seq !== loadSeqRef.current) return;
          replaceSnapshot(refreshed);
          if (!result.failures.length) {
            setPending(new Map());
            return;
          }
          const retry = reconcilePendingAfterSnapshotRefresh(baseEntries, refreshed.entries, reconciled.nextPending);
          setPending(retry.pending);
          if (retry.unverified) {
            const warning = `有 ${retry.unverified} 项无法确认仍是原条目，已从待保存列表移除。如需修改，请重新核对并勾选。`;
            setError((previous) => ({ detail: null, ...previous, message: (previous?.message ?? "") + warning }));
          }
        } catch (refreshReason) {
          if (seq !== loadSeqRef.current) return;
          setError(toggleSaveFeedback(result, formatUserErrorDetail(refreshReason), bookLabels).error);
        }
      }
    } catch (reason) {
      if (seq !== loadSeqRef.current) return;
      setImpactModal(null);
      requireVerification();
      setPending(new Map(effectivePending));
      const error = formatUserErrorDetail(reason);
      setError({ ...error, message: `${error.message} 请展开「世界书范围」，点击「刷新所选世界书」核对最新状态。` });
    } finally {
      setSaving(false);
    }
  }

  function handleRequestSave(): void {
    if (pendingChanges.length === 0) return;
    setError(null);
    const impact = evaluateWorldbookToggleImpact(baseEntries, pendingChanges);
    const brokenIndents = findNewlyBrokenIndentWarnings(baseEntries, pending);
    const hasWarnings =
      impact.protectedCoreDisabled.length > 0 ||
      impact.multiCoreEnabled.length > 0 ||
      impact.notices.length > 0 ||
      brokenIndents.length > 0;
    if (!hasWarnings) {
      void commitChanges(pending);
      return;
    }
    const suggestions = buildWorldbookLinkedSuggestions(impact, brokenIndents, baseEntries, pending);
    setCheckedSuggestions(new Set());
    setImpactModal({ impact, brokenIndents, suggestions });
  }

  function handleConfirmImpactSave(): void {
    if (!impactModal) return;
    const effectivePending = mergeWorldbookLinkedSuggestions(
      baseEntries,
      pending,
      impactModal.suggestions,
      checkedSuggestions,
    );
    void commitChanges(effectivePending);
  }

  if (!bridge && !snapshot) return null;
  return (
    <div className="flex min-w-0 flex-col gap-4 [overflow-wrap:anywhere]">
      <WorldbookScopeSection
        bookLabels={bookLabels}
        snapshot={snapshot}
        effectiveBindings={effectiveBindings}
        availableBooks={availableBooks}
        effectiveBooks={effectiveBooks}
        selectedBooks={selectedBooks}
        loading={loading}
        saving={saving || !bridge}
        onSelectEffective={() => setSelection(null)}
        onSelectAll={() => setSelection(availableBooks)}
        onToggleBook={toggleBookChoice}
        onLoad={() => void handleRequestLoad(selectedBooks)}
      />

      {differentScope && snapshot ? (
        <p role="status" className="m-0 max-h-[min(7rem,22dvh)] overflow-y-auto text-compact text-warning">
          当前编辑的世界书：{snapshot.books.map(({ name }) => bookLabels.display(name)).join("、")}
          。勾选的范围将在加载后生效。
        </p>
      ) : null}

      {targets.size !== baseEntries.length ? (
        <p role="status" className="m-0 text-compact text-warning">
          同一本书内编号重复的条目无法安全切换，请在酒馆核对后刷新。
        </p>
      ) : null}
      <WorldbookStatusBanners
        bookLabels={bookLabels}
        error={error}
        saveNotice={saveNotice}
        snapshot={snapshot}
        multiCoreWarnings={multiCoreWarnings}
        indentWarnings={indentWarnings}
      />

      {!snapshot ? (
        <div className="flex flex-col items-center gap-2 rounded-[10px] border border-dashed border-border px-4 py-10 text-center text-muted">
          <BookOpen className="size-8 text-dim" aria-hidden="true" />
          <p className="m-0 text-sm text-ink">尚未载入世界书条目</p>
          <p className="m-0 max-w-md text-xs leading-relaxed text-muted">
            请先在上方确认要查看的世界书范围，然后点击「加载所选世界书」。所有数据仅在本地酒馆与当前页面之间通信，不会上传至工坊服务器。
          </p>
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={loading || selectedBooks.length === 0}
            onClick={() => void handleRequestLoad(selectedBooks)}
          >
            <RefreshCcw aria-hidden="true" className="size-3.5" />
            立即加载当前所选世界书
          </Button>
        </div>
      ) : (
        <>
          {pending.size > 0 ? (
            <section
              aria-label="待保存的世界书改动"
              className="sticky top-[calc(var(--header-height)_+_8px)] z-20 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-accent bg-surface-raised px-4 py-2.5 shadow-lg"
            >
              <span className="text-compact font-medium text-accent-strong">
                待保存 {pending.size} 项开关改动（确认后写入酒馆）
                {pendingBooks.length > 0 ? (
                  <span className="block max-h-[min(7rem,22dvh)] overflow-y-auto">
                    {pendingBooks.some(bookLabels.ambiguous) ? "涉及同名世界书" : "将写入世界书"}：
                    {pendingBooks.map(bookLabels.display).join("、")}
                  </span>
                ) : null}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setPending(new Map())}>
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  撤销改动
                </Button>
                <Button type="button" size="sm" variant="default" disabled={busy} onClick={handleRequestSave}>
                  <Save className="size-3.5" aria-hidden="true" />
                  {saving ? "保存中…" : "确认保存"}
                </Button>
              </div>
            </section>
          ) : null}

          <WorldbookFilterBar
            treeMode={treeMode}
            onSwitchTreeMode={switchTreeMode}
            search={search}
            onSearchChange={setSearch}
            originFilter={originFilter}
            onOriginFilterChange={setOriginFilter}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            showInternalAndControl={showInternalAndControl}
            onShowInternalChange={setShowInternalAndControl}
            hiddenCount={fullHiddenCounts.internal + fullHiddenCounts.control}
            projectFilter={projectFilter}
            projectTitleMap={projectTitleMap}
            onClearProjectFilter={() => setProjectFilter(null)}
            stats={tree.stats}
            onExpandAll={() => setExpandedIds(new Set(collectAllTreeNodeIds(tree.roots)))}
            onCollapseAll={() => setExpandedIds(new Set())}
          />

          <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_390px]">
            <div className="flex min-w-0 flex-col gap-2.5">
              {tree.roots.length === 0 ? (
                <div className="rounded-[10px] border border-dashed border-border px-4 py-10 text-center text-sm text-muted">
                  当前筛选条件下没有匹配的世界书条目。
                </div>
              ) : (
                tree.roots.map((root) => (
                  <WorldbookTreeBranch
                    bookLabels={bookLabels}
                    key={root.id}
                    targets={targets}
                    node={root}
                    expandedIds={expandedIds}
                    forceExpand={hasActiveSearchOrProject}
                    pending={pending}
                    selectedEntryKey={selectedEntryKey}
                    showBookBadge={showBookBadge}
                    saving={busy}
                    projectTitleMap={projectTitleMap}
                    relationCountMap={relationCountMap}
                    onToggleExpand={handleToggleExpand}
                    onToggleBranch={handleToggleBranch}
                    onToggleEntry={handleToggleEntry}
                    onSelectEntry={handleSelectEntry}
                  />
                ))
              )}
            </div>

            <WorldbookEntryInspector
              bookLabels={bookLabels}
              entry={selectedEntry}
              bridge={bridge}
              projectTitleMap={projectTitleMap}
              mobile={isMobile}
              onEntryChanged={requireVerification}
              onClose={() => setSelectedEntryRef(null)}
            />
          </div>
        </>
      )}

      <WorldbookImpactDialog
        bookLabels={bookLabels}
        impactModal={impactModal}
        checkedSuggestions={checkedSuggestions}
        saving={busy}
        onToggleSuggestion={(key, checked) => {
          setCheckedSuggestions((prev) => {
            const next = new Set(prev);
            if (checked) next.add(key);
            else next.delete(key);
            return next;
          });
        }}
        onClose={() => {
          setImpactModal(null);
          setError(null);
        }}
        onConfirm={handleConfirmImpactSave}
      />
    </div>
  );
}
