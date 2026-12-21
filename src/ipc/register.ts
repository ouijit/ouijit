import { typedPush } from './helpers';
import { startHookServer, stopHookServer, installWrapper, migrateFromSettingsHooks } from '../hookServer';
import { registerSandboxProviders, cleanupSandboxProviders } from '../sandbox';
import { registerProjectHandlers } from './handlers/project';
import { registerFolderHandlers } from './handlers/folders';
import { registerGitHandlers } from './handlers/git';
import { registerPtyHandlers } from './handlers/pty';
import { registerTaskHandlers } from './handlers/task';
import { registerWorktreeHandlers } from './handlers/worktree';
import { registerHookHandlers } from './handlers/hooks';
import { registerSandboxHandlers } from './handlers/sandbox';
import { registerSettingsHandlers } from './handlers/settings';
import { registerScriptHandlers } from './handlers/scripts';
import { registerPlanHandlers, cleanupPlanWatchers } from './handlers/plan';
import { registerHealthHandlers } from './handlers/health';
import { registerGithubHandlers } from './handlers/github';
import { registerLinearHandlers } from './handlers/linear';
import { registerDiffPanelHandlers } from './handlers/diffPanel';
import { registerAnalysisHandlers } from './handlers/analysis';
import { registerChatHandlers } from './handlers/chat';
import { registerDecisionHandlers } from './handlers/decisions';
import { registerOuidHandlers } from './handlers/ouid';
import { registerSessionHandlers } from './handlers/sessions';
import { cleanupAutomations, registerAutomationHandlers } from './handlers/automations';
import { registerOrchestrationHandlers } from './handlers/orchestration';
import { initCliPanels } from '../cliPanels';
import { setLensAnnouncer } from '../lens/announce';

/**
 * Registers ouid's handlers. The hook server comes first: a terminal spawned
 * before it listens would be handed no API to call.
 */
export async function registerIpcHandlers(apiPort = 0): Promise<void> {
  await startHookServer(apiPort);
  installWrapper();
  migrateFromSettingsHooks();

  // Register sandbox backends before PTY handlers so spawns can resolve them.
  registerSandboxProviders();

  registerProjectHandlers();
  registerFolderHandlers();
  registerGitHandlers();
  registerPtyHandlers();
  registerTaskHandlers();
  registerWorktreeHandlers();
  registerHookHandlers();
  registerSandboxHandlers();
  registerSettingsHandlers();
  registerScriptHandlers();
  registerPlanHandlers();
  registerHealthHandlers();
  registerGithubHandlers();
  registerLinearHandlers();
  registerDiffPanelHandlers();
  registerAnalysisHandlers();
  registerChatHandlers();
  registerDecisionHandlers();
  registerOuidHandlers();
  registerSessionHandlers();
  registerAutomationHandlers();
  registerOrchestrationHandlers();
  initCliPanels();
  setLensAnnouncer((change) => typedPush('lens:changed', change));
}

export async function cleanupIpc(): Promise<void> {
  cleanupSandboxProviders();
  cleanupPlanWatchers();
  await cleanupAutomations();
  await stopHookServer();
}
