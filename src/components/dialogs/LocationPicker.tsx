import { useState, type ReactNode } from 'react';
import { Icon } from '../terminal/Icon';
import { MenuDivider, MenuPopover } from '../ui/Menu';
import { useMachineStore } from '../../stores/machineStore';

function LocationItem({
  checked,
  icon,
  label,
  onClick,
}: {
  checked?: boolean;
  icon: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      {...(checked !== undefined && { 'aria-checked': checked })}
      className="w-full text-left px-2.5 py-1.5 rounded-[7px] text-sm flex items-center gap-2 text-text-primary hover:bg-ink/[0.08] transition-colors duration-100"
      onClick={onClick}
    >
      <span className="w-3.5 flex items-center justify-center shrink-0">
        {checked && <Icon name="check" className="w-[13px] h-[13px]" />}
      </span>
      <Icon name={icon} className="w-[15px] h-[15px] text-text-secondary" />
      <span className="flex-1 truncate">{label}</span>
    </button>
  );
}

export function LocationRow({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 mx-1 mb-3.5">
      <span className="text-[13px] text-text-secondary">Location</span>
      <div className="ml-auto">{children}</div>
    </div>
  );
}

/** Where a project is added: this computer, by `null`, or a machine by its host. */
export function LocationPicker({
  host,
  onChange,
  onAddMachine,
}: {
  host: string | null;
  onChange: (host: string | null) => void;
  onAddMachine: () => void;
}) {
  const [open, setOpen] = useState(false);
  const machines = useMachineStore((state) => state.machines).filter((machine) => machine.enabled);
  const current = machines.find((machine) => machine.host === host);
  const pick = (next: string | null) => {
    setOpen(false);
    onChange(next);
  };
  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      className="w-56 max-h-[22rem]"
      trigger={(ref) => (
        <button
          ref={ref}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Location"
          className="btn-secondary btn-compact flex items-center gap-2 whitespace-nowrap"
          onClick={() => setOpen((was) => !was)}
        >
          <Icon name={host ? 'hard-drives' : 'laptop'} className="w-[15px] h-[15px] text-text-secondary" />
          {host ? (current?.name ?? host) : 'This Mac'}
          <Icon name="caret-up-down" className="w-3 h-3 text-text-tertiary" />
        </button>
      )}
    >
      <LocationItem checked={host === null} icon="laptop" label="This Mac" onClick={() => pick(null)} />
      {machines.length > 0 && <MenuDivider />}
      {machines.map((machine) => (
        <LocationItem
          key={machine.host}
          checked={machine.host === host}
          icon="hard-drives"
          label={machine.name}
          onClick={() => pick(machine.host)}
        />
      ))}
      <MenuDivider />
      <LocationItem
        icon="plus"
        label="Add machine…"
        onClick={() => {
          setOpen(false);
          onAddMachine();
        }}
      />
    </MenuPopover>
  );
}
