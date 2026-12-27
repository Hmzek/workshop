import { clsx } from "clsx";
import type { Dispatch } from "react";
import type { ProjectSummary } from "../../api";
import { Button } from "../../components/ui/button";
import { BatchTaskDialog, type useBatchTask } from "../installed/BatchResults";
import {
  BATCH_ITEM_ROW_CLASS,
  BATCH_LIST_CLASS,
  INSTALL_LEGEND_CLASS,
  INSTALL_OPTION_CLASS,
  INSTALL_TARGETS_CLASS,
} from "../installed/installDialogStyles";
import { type WorldbookGroups, WorldbookTargetFields } from "../installed/WorldbookTargetFields";
import type { BatchAction, SubscriptionBatch } from "./subscriptionBatch";

export function BatchInstallDialog({
  subscribedItems,
  form,
  dispatch,
  selectedCount,
  bookGroups,
  characterName,
  isTargetAlreadyBound,
  allowOverwriteAnomalies,
  onAllowOverwriteAnomaliesChange,
  installBlock,
  task,
  onInspect,
  onStart,
}: {
  subscribedItems: ProjectSummary[];
  form: SubscriptionBatch;
  dispatch: Dispatch<BatchAction>;
  selectedCount: number;
  bookGroups: WorldbookGroups;
  characterName: string | null;
  isTargetAlreadyBound: boolean;
  allowOverwriteAnomalies: boolean;
  onAllowOverwriteAnomaliesChange: (checked: boolean) => void;
  installBlock: string | null;
  task: ReturnType<typeof useBatchTask>;
  onInspect: () => void;
  onStart: () => void;
}) {
  const { selectedIds, targetWorldbook, createWorldbook } = form;
  return (
    <BatchTaskDialog
      task={task}
      action="安装"
      title="一键批量安装订阅项目"
      runningDescription="正在依次下载并安装已选项目，请勿关闭酒馆或切换角色卡。"
      prepareDescription="选择要安装的项目与目标世界书，系统将按顺序自动装入酒馆。"
      canStart={selectedCount > 0 && !installBlock}
      total={selectedCount}
      onStart={onStart}
      onInspect={onInspect}
    >
      <fieldset className={INSTALL_TARGETS_CLASS}>
        <legend className={INSTALL_LEGEND_CLASS}>目标世界书（用于包含世界书条目的项目）</legend>
        <WorldbookTargetFields
          showMissingTarget={false}
          create={createWorldbook}
          onCreateChange={(checked) => dispatch({ type: "create", checked })}
          target={targetWorldbook}
          onTargetChange={(name) => dispatch({ type: "target", name })}
          bookGroups={bookGroups}
          activeCharacter={characterName}
          isTargetAlreadyBound={isTargetAlreadyBound}
        />
      </fieldset>

      <label
        className={clsx(
          INSTALL_OPTION_CLASS,
          "cursor-pointer rounded-lg border px-3 py-2.5 transition-colors",
          allowOverwriteAnomalies ? "border-warning/45 bg-warning/8" : "border-border bg-surface/60",
        )}
      >
        <input
          type="checkbox"
          checked={allowOverwriteAnomalies}
          onChange={(event) => onAllowOverwriteAnomaliesChange(event.target.checked)}
        />
        <span>目标位置已有同作品内容或残留时，清理旧内容并覆盖安装</span>
      </label>

      <div className="flex flex-wrap items-center justify-between gap-2 text-compact">
        <strong>
          选择项目（已选 {selectedCount} / {subscribedItems.length}）
        </strong>
        <div className="flex gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => dispatch({ type: "selectAll", subscribed: subscribedItems })}
          >
            全选（{subscribedItems.length}）
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => dispatch({ type: "clear" })}>
            清空
          </Button>
        </div>
      </div>
      <ul className={BATCH_LIST_CLASS}>
        {subscribedItems.map((project) => (
          <li key={project.id} className={BATCH_ITEM_ROW_CLASS}>
            <label className="inline-flex min-w-0 cursor-pointer items-center gap-2 [&_input]:accent-[var(--accent)]">
              <input
                type="checkbox"
                checked={selectedIds.has(project.id)}
                onChange={() => dispatch({ type: "toggle", id: project.id })}
              />
              <span className="font-medium text-ink [overflow-wrap:anywhere]">{project.title}</span>
            </label>
            <span className="text-xs text-dim">
              {project.author.name}
              {project.includedTypes.length ? ` · ${project.includedTypes.join("、")}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </BatchTaskDialog>
  );
}
