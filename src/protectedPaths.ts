import * as os from 'node:os';
import * as path from 'node:path';

// macOS asks the user before an app reads inside these, so ouid only goes there for something the user did there.
function macRoots(home: string): string[] {
  return [
    ...['Desktop', 'Documents', 'Downloads', 'Library/Mobile Documents', 'Library/CloudStorage'].map((dir) =>
      path.join(home, dir),
    ),
    '/Volumes',
  ];
}

let override: string[] | null = null;

export function protectedRoots(): string[] {
  if (override) return override;
  return process.platform === 'darwin' ? macRoots(os.homedir()) : [];
}

export function setProtectedRootsForTesting(roots: string[] | null): void {
  override = roots;
}

export function protectedRootOf(target: string): string | undefined {
  const resolved = path.resolve(target);
  return protectedRoots().find((root) => resolved === root || resolved.startsWith(root + path.sep));
}

export function isProtected(target: string): boolean {
  return protectedRootOf(target) !== undefined;
}

/** A PATH with its protected directories moved last, so a lookup that finds its binary elsewhere never reaches them. */
export function protectedLast(pathValue: string): string {
  const dirs = pathValue.split(path.delimiter);
  return [...dirs.filter((dir) => !isProtected(dir)), ...dirs.filter(isProtected)].join(path.delimiter);
}

export function withoutWrapperDir(pathValue: string, wrapperDir: string): string {
  return pathValue
    .split(path.delimiter)
    .filter((dir) => dir && path.resolve(dir) !== path.resolve(wrapperDir))
    .join(path.delimiter);
}

export function withoutProtected(pathValue: string): string {
  return pathValue
    .split(path.delimiter)
    .filter((dir) => !isProtected(dir))
    .join(path.delimiter);
}
