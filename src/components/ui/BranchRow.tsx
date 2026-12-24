import type { ReactNode } from 'react';
import { Icon } from '../terminal/Icon';
import { FadeLine } from './FadeLine';

export function BranchRow({
  icon,
  label,
  mono = false,
  tone = '',
  trailing,
  children,
}: {
  icon: string;
  label?: string;
  mono?: boolean;
  tone?: string;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 min-h-5 min-w-0">
      <Icon name={icon} className={`w-3.5 h-3.5 ${tone || 'text-text-tertiary'}`} />
      {label && <span className="shrink-0 whitespace-nowrap text-text-tertiary">{label}</span>}
      <FadeLine className={`${trailing ? 'flex-1' : ''} ${mono ? 'font-mono text-[11.5px]' : ''}`}>{children}</FadeLine>
      {trailing && <span className="shrink-0 whitespace-nowrap text-text-tertiary">{trailing}</span>}
    </div>
  );
}
