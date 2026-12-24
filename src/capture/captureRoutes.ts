/**
 * Capture-only HTTP routes. Gated on OUIJIT_CAPTURE_MODE=1 — in production
 * builds these return 404 because `isCaptureMode()` short-circuits the
 * handlers before they read the request.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { typedPush } from '../ipc/helpers';
import { captureShot } from '../cliPanels';
import { saveLens } from '../lens/config';
import { postDiffLens } from '../lens/worktreeSubject';
import { isCaptureMode } from './captureMode';
import { conversationDir } from '../chat/homeChat';
import type { CaptureNavigatePayload } from './types';

export interface CaptureHandlerContext {
  body: Record<string, unknown>;
}

/**
 * Stores the grouping under a lens of the payload's name, so the pane opens on
 * it. Nothing here runs an agent: the lens is written straight to where a run
 * would have left it, pinned to the change the fixture just made.
 */
async function stageDiffLens(payload: CaptureNavigatePayload): Promise<void> {
  const staged = payload.diffLens;
  if (!staged || !payload.projectPath) return;
  const lens = await saveLens(payload.projectPath, { name: staged.name, instruction: staged.instruction });
  await postDiffLens(
    {
      projectPath: payload.projectPath,
      worktreePath: staged.worktreePath,
      base: staged.base,
      branch: staged.branch,
    },
    staged.groups,
    lens,
  );
}

/** Writes the conversation's plan where its agent would have, and tells the renderer where that is. */
async function stageHomeChatPlan(payload: CaptureNavigatePayload): Promise<void> {
  const plan = payload.homeChat?.plan;
  if (!plan) return;
  const dir = conversationDir(payload.homeChat!.info.id);
  await fs.promises.mkdir(dir, { recursive: true });
  plan.path = path.join(dir, plan.filename);
  await fs.promises.writeFile(plan.path, plan.markdown);
}

export async function handleCaptureNavigate(ctx: CaptureHandlerContext): Promise<{ ok: true }> {
  if (!isCaptureMode()) throw new Error('Capture mode disabled');
  const payload = ctx.body as unknown as CaptureNavigatePayload;
  if (!payload || typeof payload.scene !== 'string') {
    throw new Error('Missing scene in body');
  }
  await stageDiffLens(payload);
  await stageHomeChatPlan(payload);
  typedPush('capture:navigate', payload);
  return { ok: true };
}

/**
 * Navigate + capture in one shot. The window is the app's, so the shot itself
 * is taken there: `capture:shoot` asks it, and it answers on `capture:shot`.
 */
export async function handleCaptureSnapshot(
  ctx: CaptureHandlerContext,
): Promise<{ ok: true; outPath: string; bytes: number; mode: 'native' | 'content'; active?: boolean }> {
  if (!isCaptureMode()) throw new Error('Capture mode disabled');
  const body = ctx.body as {
    payload?: CaptureNavigatePayload;
    outPath?: string;
    settleMs?: number;
    mode?: 'native' | 'content';
  };
  if (!body.payload || typeof body.payload.scene !== 'string') {
    throw new Error('Missing payload.scene');
  }
  if (typeof body.outPath !== 'string' || !path.isAbsolute(body.outPath)) {
    throw new Error('Missing absolute outPath');
  }
  await stageDiffLens(body.payload);
  await stageHomeChatPlan(body.payload);
  typedPush('capture:navigate', body.payload);
  await new Promise((r) => setTimeout(r, body.settleMs ?? 800));
  const shot = await captureShot({ outPath: body.outPath, mode: body.mode ?? 'native' });
  if (!shot.ok) throw new Error(shot.error);
  return { ok: true, outPath: body.outPath, bytes: shot.bytes, mode: shot.mode, active: shot.active };
}
