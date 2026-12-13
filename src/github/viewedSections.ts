/**
 * A lens can put one file in three parts and each is read on its own, but what
 * survives is a claim about the file: parts are held apart only until every part
 * of a file has been marked, at which point the file itself is.
 */

import { sectionKey, type ResolvedGroup } from '../lens/lens';
import { toggleIn } from '../utils/toggleIn';
import type { DiffFoldChange } from '../types';

export function isSectionViewed(
  viewedPaths: ReadonlySet<string>,
  viewedSections: ReadonlySet<string>,
  section: string,
  path: string,
): boolean {
  return viewedPaths.has(path) || viewedSections.has(section);
}

export interface ViewedChange {
  /** Parts still marked on their own. */
  sections: Set<string>;
  /** Set only when the file's own claim moves: every part read, or one unread again. */
  file?: boolean;
}

/**
 * `siblings` is every part of that file on screen, including this one. Without a
 * lens a file is its own only part, and this reduces to marking the file.
 */
export function markSection(
  viewedSections: ReadonlySet<string>,
  whole: boolean,
  siblings: readonly string[],
  section: string,
  next: boolean,
): ViewedChange {
  const marks = new Set(viewedSections);

  if (!next) {
    if (!whole) {
      marks.delete(section);
      return { sections: marks };
    }
    // The parts were let go when the file was claimed whole. Unreading one hands
    // the others back rather than losing them.
    for (const sibling of siblings) if (sibling !== section) marks.add(sibling);
    marks.delete(section);
    return { sections: marks, file: false };
  }

  if (whole) return { sections: marks };
  marks.add(section);
  if (!siblings.every((sibling) => marks.has(sibling))) return { sections: marks };

  for (const sibling of siblings) marks.delete(sibling);
  return { sections: marks, file: true };
}

/** Every part each file appears in, for `markSection`'s `siblings`. */
export function partsOfFile(groups: readonly ResolvedGroup[] | null): Map<string, string[]> {
  const byFile = new Map<string, string[]>();
  for (const group of groups ?? []) {
    for (const slice of group.slices) {
      byFile.set(slice.path, [...(byFile.get(slice.path) ?? []), sectionKey(group.id, slice.path)]);
    }
  }
  return byFile;
}

/**
 * `markSection` over one set that holds files by path and parts by section key,
 * answered as the ids that change, each naming the file whose content it holds to.
 */
export function viewedChanges(
  marks: ReadonlySet<string>,
  path: string,
  siblings: readonly string[],
  section: string,
  next: boolean,
): DiffFoldChange[] {
  const moved = markSection(marks, marks.has(path), siblings, section, next);
  const after = toggleIn(moved.sections, path, moved.file ?? marks.has(path));
  return [...new Set([path, ...siblings])]
    .filter((id) => after.has(id) !== marks.has(id))
    .map((id) => ({ id, folded: after.has(id), file: path }));
}
