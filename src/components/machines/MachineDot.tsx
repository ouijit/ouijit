import { DOT_CLASS, type MachineDot as Dot } from './machineStatus';

export function MachineDot({ dot, className = 'w-1.5 h-1.5' }: { dot: Dot; className?: string }) {
  return <span aria-hidden className={`${className} rounded-full shrink-0 ${DOT_CLASS[dot]}`} />;
}
