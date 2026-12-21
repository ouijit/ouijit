import * as fs from 'node:fs';
import * as path from 'node:path';
import { typedHandle, typedPush } from '../helpers';
import { getLogger } from '../../logger';
import { resolveWithinBase, isSymlinkEscapeError } from '../../utils/pathSafety';
import { markdownImageFile, readImageDataUrl } from '../../markdownImages';
import { watchFile, watchFileContents } from '../../fileWatch';
import { listMarkdownFiles } from '../../markdownFiles';

const planLog = getLogger().scope('plan');

function isMarkdownFile(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === '.md';
}

interface PlanWatch {
  stop: () => void;
  images: Map<string, () => void>;
}

const watchers = new Map<string, PlanWatch>();

function warn(message: string, planPath: string, err: unknown): void {
  planLog.warn(message, { planPath, error: err instanceof Error ? err.message : String(err) });
}

function stopWatch(watch: PlanWatch): void {
  watch.stop();
  for (const stop of watch.images.values()) stop();
}

export function registerPlanHandlers(): void {
  typedHandle('plan:read', async (planPath) => {
    const resolved = path.resolve(planPath);
    if (!isMarkdownFile(resolved)) return null;
    try {
      return await fs.promises.readFile(resolved, 'utf-8');
    } catch {
      return null;
    }
  });

  typedHandle('plan:read-image', async (planPath, src) => {
    const resolved = path.resolve(planPath);
    if (!isMarkdownFile(resolved)) return null;
    const file = markdownImageFile(resolved, src);
    const watch = watchers.get(resolved);
    // The panel shows each image as it was read, so a changed image re-sends the plan to be shown again.
    if (watch && !watch.images.has(file)) {
      try {
        watch.images.set(
          file,
          watchFile(file, () => {
            fs.promises.readFile(resolved, 'utf-8').then(
              (content) => typedPush('plan:content-changed', planPath, content),
              (err: unknown) => warn('failed to read plan file on image change', resolved, err),
            );
          }),
        );
      } catch (err) {
        warn('failed to watch plan image', resolved, err);
      }
    }
    return readImageDataUrl(file);
  });

  typedHandle('plan:watch', (planPath) => {
    const resolved = path.resolve(planPath);
    if (!isMarkdownFile(resolved)) return { success: false };
    if (watchers.has(resolved)) return { success: true };

    try {
      const stop = watchFileContents(
        resolved,
        (content) => typedPush('plan:content-changed', planPath, content),
        (err) => warn('failed to read plan file on change', resolved, err),
      );
      watchers.set(resolved, { stop, images: new Map() });
      return { success: true };
    } catch (err) {
      warn('failed to watch plan file', resolved, err);
      return { success: false };
    }
  });

  typedHandle('plan:unwatch', (planPath) => {
    const resolved = path.resolve(planPath);
    const watch = watchers.get(resolved);
    if (watch) stopWatch(watch);
    watchers.delete(resolved);
  });

  typedHandle('plan:check-files-exist', async (workspaceRoot, filePaths) => {
    const result: Record<string, boolean> = {};
    await Promise.all(
      filePaths.map(async (fp) => {
        try {
          // resolveWithinBase follows symlinks through to the real path
          // and rejects anything that escapes the worktree — prevents
          // a guest-planted symlink from leaking the existence of host
          // files outside the worktree boundary.
          const resolved = await resolveWithinBase(workspaceRoot, fp);
          await fs.promises.access(resolved);
          result[fp] = true;
        } catch (err) {
          if (isSymlinkEscapeError(err)) {
            planLog.warn('file check rejected symlink escape', {
              workspaceRoot,
              file: fp,
              resolved: err.resolved,
            });
          }
          result[fp] = false;
        }
      }),
    );
    return result;
  });

  typedHandle('plan:list-files', (dir) => listMarkdownFiles(dir));
}

export function cleanupPlanWatchers(): void {
  for (const watch of watchers.values()) stopWatch(watch);
  watchers.clear();
}
