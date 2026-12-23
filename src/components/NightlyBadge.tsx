import { isNightly } from '../appIdentity';

/** Marks the window as Ouijit Nightly's, in its icon's colors. Nothing in stable. */
export function NightlyBadge({ className = '' }: { className?: string }) {
  if (!isNightly) return null;
  return (
    <span
      className={`shrink-0 px-2 py-1 rounded-full bg-gradient-to-b from-[#c2418f] to-[#8f32ad] text-[11px] font-semibold leading-none text-white ${className}`}
    >
      Nightly
    </span>
  );
}
