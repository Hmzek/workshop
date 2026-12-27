import { Input } from "../../components/ui/input";
import { INSTALL_OPTION_CLASS } from "./installDialogStyles";
import type { HostWorldbooks } from "./scanScope";

const INSTALL_SELECT_CLASS = "w-full rounded-md border border-border bg-surface p-2 text-ink pointer-coarse:text-base";

const INSTALL_BOUND_NOTE_CLASS =
  "-mt-1 mb-0 rounded-md border border-[#6ab57e]/34 bg-[#6ab57e]/8 px-2.5 py-1.5 text-xs text-[#a8d8b5]";

export function buildWorldbookGroups(worldbooks: HostWorldbooks | null | undefined) {
  const primary = worldbooks?.primary ?? null;
  const additional = new Set(worldbooks?.additional ?? []);
  const chat = worldbooks?.chat ?? null;
  const available = [...new Set(worldbooks?.available ?? [])];
  const bound: Array<{ name: string; label: string }> = [];
  const unbound: Array<{ name: string; label: string }> = [];

  for (const name of available) {
    const tags: string[] = [];
    if (name === primary) tags.push("主世界书");
    if (additional.has(name)) tags.push("附加世界书");
    if (chat && name === chat) tags.push("聊天世界书");
    if (tags.length > 0) {
      bound.push({ name, label: `${name}（${tags.join(" / ")}）` });
    } else {
      unbound.push({ name, label: `${name}（未绑定）` });
    }
  }
  const optionGroups = [
    { label: "当前角色卡 / 聊天世界书", options: bound },
    { label: "未绑定世界书", options: unbound },
  ].filter((group) => group.options.length > 0);
  return { primary, additional, available, optionGroups };
}

export type WorldbookGroups = ReturnType<typeof buildWorldbookGroups>;

export type WorldbookTargetProps = {
  create: boolean;
  onCreateChange: (value: boolean) => void;
  target: string;
  onTargetChange: (value: string) => void;
  bookGroups: WorldbookGroups;
  activeCharacter: string | null;
  isTargetAlreadyBound: boolean;
};

export function WorldbookTargetFields({
  create,
  onCreateChange,
  target,
  onTargetChange,
  bookGroups,
  activeCharacter,
  isTargetAlreadyBound,
  showMissingTarget,
}: WorldbookTargetProps & { showMissingTarget: boolean }) {
  const trimmedTarget = target.trim();
  return (
    <>
      <label className={INSTALL_OPTION_CLASS}>
        <input type="checkbox" checked={create} onChange={(event) => onCreateChange(event.target.checked)} />
        新建世界书（名称不能与现有世界书重复）
      </label>
      {create ? (
        <Input
          aria-label="新世界书名称"
          value={target}
          onChange={(event) => onTargetChange(event.target.value)}
          placeholder="输入新世界书名称"
        />
      ) : (
        <select
          className={INSTALL_SELECT_CLASS}
          aria-label="目标世界书"
          value={target}
          onChange={(event) => onTargetChange(event.target.value)}
        >
          <option value="">请选择世界书</option>
          {bookGroups.optionGroups.map(({ label, options }) => (
            <optgroup key={label} label={label}>
              {options.map((option) => (
                <option key={option.name} value={option.name}>
                  {option.label}
                </option>
              ))}
            </optgroup>
          ))}
          {showMissingTarget && trimmedTarget && !bookGroups.available.includes(trimmedTarget) ? (
            <option value={trimmedTarget}>{trimmedTarget}</option>
          ) : null}
        </select>
      )}
      {isTargetAlreadyBound ? (
        <p className={INSTALL_BOUND_NOTE_CLASS}>该世界书已绑定到当前角色卡「{activeCharacter}」，无需重复绑定。</p>
      ) : (
        <p className={INSTALL_BOUND_NOTE_CLASS}>
          如需绑定，安装后请在酒馆角色管理的「更多 → 链接到世界书」中附加目标书。
        </p>
      )}
    </>
  );
}
