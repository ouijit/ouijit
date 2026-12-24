import { StatusGlyph } from '../../../src/components/terminal/StatusDot';

/**
 * A thinking row shows the app's own thinking glyph, unchanged: a 2×2 grid whose unlit cell orbits
 * (StatusGlyph status="thinking"), in the row's status slot and, folded, the group's (GroupMark).
 * Sandboxed, it wears today's ring (SandboxRing).
 */
export function ThinkingTrail({ active, sandboxed = false }: { active: boolean; sandboxed?: boolean }) {
  if (!active) return null;
  // As SidebarRows' StatusSlot and GroupMark: a 14px slot holding the 6px glyph.
  return (
    <span className="w-3.5 flex items-center justify-center shrink-0">
      <StatusGlyph status="thinking" sandboxProvider={sandboxed ? 'nono' : undefined} />
    </span>
  );
}
