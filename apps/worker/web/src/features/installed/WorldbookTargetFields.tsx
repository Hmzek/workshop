import { Input } from "../../components/ui/input";
import { INSTALL_OPTION_CLASS } from "./installDialogStyles";
import type { WorldbookGroups, WorldbookTarget } from "./worldbookTarget";

const INSTALL_SELECT_CLASS = "w-full rounded-md border border-border bg-surface p-2 text-ink pointer-coarse:text-base";

const INSTALL_BOUND_NOTE_CLASS =
  "-mt-1 mb-0 rounded-md border border-[#6ab57e]/34 bg-[#6ab57e]/8 px-2.5 py-1.5 text-xs text-[#a8d8b5]";

export type WorldbookTargetProps = {
  choice: WorldbookTarget;
  onCreateChange: (value: boolean) => void;
  onTargetChange: (value: string) => void;
  bookGroups: WorldbookGroups;
  activeCharacter: string | null;
};

export function WorldbookTargetFields({
  choice,
  onCreateChange,
  onTargetChange,
  bookGroups,
  activeCharacter,
}: WorldbookTargetProps) {
  const { value, alreadyBound, options } = choice;
  return (
    <>
      <label className={INSTALL_OPTION_CLASS}>
        <input
          type="checkbox"
          checked={options.createWorldbook}
          onChange={(event) => onCreateChange(event.target.checked)}
        />
        新建世界书（名称不能与现有世界书重复）
      </label>
      {options.createWorldbook ? (
        <Input
          aria-label="新世界书名称"
          value={value}
          onChange={(event) => onTargetChange(event.target.value)}
          placeholder="输入新世界书名称"
        />
      ) : (
        <select
          className={INSTALL_SELECT_CLASS}
          aria-label="目标世界书"
          value={value}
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
          {value && !bookGroups.available.includes(value) ? <option value={value}>{value}</option> : null}
        </select>
      )}
      {alreadyBound ? (
        <p className={INSTALL_BOUND_NOTE_CLASS}>该世界书已绑定到当前角色卡「{activeCharacter}」，无需重复绑定。</p>
      ) : (
        <p className={INSTALL_BOUND_NOTE_CLASS}>
          如需绑定，安装后请在酒馆角色管理的「更多 → 链接到世界书」中附加目标书。
        </p>
      )}
    </>
  );
}
