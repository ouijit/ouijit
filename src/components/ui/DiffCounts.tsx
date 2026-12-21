export function DiffCounts({
  additions,
  deletions,
  className = '',
}: {
  additions: number;
  deletions: number;
  className?: string;
}) {
  return (
    <span className={`shrink-0 font-mono tabular-nums ${className}`}>
      <span className="text-diff-added">+{additions.toLocaleString()}</span>{' '}
      <span className="text-diff-removed">-{deletions.toLocaleString()}</span>
    </span>
  );
}
