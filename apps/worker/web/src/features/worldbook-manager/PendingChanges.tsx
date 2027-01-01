import { Trigger as DialogTrigger } from "@radix-ui/react-dialog";
import type { RegexToggleChange, WorldbookToggleChange } from "@workshop/contracts";
import { ListChecks } from "lucide-react";
import { type Dispatch, type SetStateAction, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { previewToggleChanges, type ToggleTarget } from "./worldbookManagerModel";

export function PendingChanges({
  changes,
  filtered,
  character,
  busy,
  saving,
  setPending,
  onSave,
}: {
  changes: (WorldbookToggleChange | RegexToggleChange)[];
  filtered: readonly ToggleTarget[];
  character?: { name: string; positions: ReadonlyMap<string, number> };
  busy: boolean;
  saving: boolean;
  setPending: Dispatch<SetStateAction<Map<string, boolean>>>;
  onSave: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { rows, opening, outside } = previewToggleChanges(changes, filtered);
  const kind = character ? "角色正则" : "世界书";
  const total = rows.length;
  const saveLabel = saving ? "保存中…" : `保存全部 ${total} 项`;
  return (
    <section
      aria-label={character ? "待保存的正则改动" : "待保存的世界书改动"}
      className="sticky top-[calc(var(--header-height)_+_8px)] z-20 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-[10px] border border-accent bg-surface-raised px-2 py-1.5 shadow-lg sm:px-4"
    >
      <div role="status" className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
        <strong className="text-compact text-accent-strong">待保存 {total} 项</strong>
        <span>
          开 {opening} · 关 {total - opening}
        </span>
        {outside > 0 && <span className="font-medium text-warning">筛选外 {outside} 项</span>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 max-sm:grow">
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button type="button" size="sm" className="min-h-9 gap-1" disabled={busy || !total}>
              <ListChecks className="size-4" aria-hidden="true" />
              看明细
            </Button>
          </DialogTrigger>
          <DialogContent mobileSheet layout="stack" heightLimit="detail" maxWidth="max-w-[600px]">
            <DialogHeader>
              <DialogTitle>
                {kind}改动明细 · {total} 项
              </DialogTitle>
              <DialogDescription>
                {character ? "仅修改当前角色卡。" : "保存到本地世界书。"}
                {outside > 0 && `含筛选外 ${outside} 项。`}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="px-4">
              <ul className="divide-y divide-border">
                {rows.map(({ key, change, hidden }) => {
                  const name = change.expectedName || "未命名";
                  const source =
                    "bookName" in change
                      ? `${change.bookName} · #${change.uid}`
                      : `${character?.name} · #${character?.positions.get(key)}`;
                  return (
                    <li key={key} className="flex items-center gap-3 py-3">
                      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          <strong className="text-compact">{name}</strong>
                          <span className={change.enabled ? "text-[#79c985]" : "text-accent-strong"}>
                            {change.enabled ? "关闭 → 开启" : "开启 → 关闭"}
                          </span>
                          {hidden && <span className="text-warning">筛选外</span>}
                        </div>
                        <div className="mt-0.5 text-xs text-muted">{source}</div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        className="min-h-10 shrink-0"
                        aria-label={`撤销 ${name}（${source}）`}
                        disabled={busy}
                        onClick={() =>
                          setPending((prev) => {
                            const next = new Map(prev);
                            next.delete(key);
                            return next;
                          })
                        }
                      >
                        撤销
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </DialogBody>
            <DialogFooter>
              <Button type="button" onClick={() => setOpen(false)}>
                继续编辑
              </Button>
              <Button
                type="button"
                variant="default"
                disabled={busy}
                onClick={() => {
                  setOpen(false);
                  onSave();
                }}
              >
                {saveLabel}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Button
          type="button"
          size="sm"
          className="min-h-9"
          variant="ghost"
          disabled={busy}
          onClick={() => setPending(new Map())}
        >
          全部撤销
        </Button>
        <Button
          type="button"
          size="sm"
          className="min-h-9"
          variant="default"
          disabled={busy || !total}
          onClick={onSave}
        >
          {saveLabel}
        </Button>
      </div>
    </section>
  );
}
