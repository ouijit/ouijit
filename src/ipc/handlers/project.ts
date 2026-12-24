import os from 'os';
import { typedHandle, typedPush } from '../helpers';
import { getProjectList } from '../../projectList';
import { getChatRepo, removeProject, reorderProjects, setProjectIconColor } from '../../db';
import { clearProjectIcon, setProjectIcon } from '../../projectIcons';
import { invalidateAnalysis } from '../../analysis/service';
import { initGitRepo } from '../../projectCreator';
import { getDefaultProjectsDir, prepareProjectsFolderChange, applyProjectsFolderChange } from '../../projectsFolder';
import { addExistingProject, createAndRegisterProject } from '../../services/projectRegistration';
import { cancelClone, listCloneJobs, retryClone, setCloneListeners, startClone } from '../../services/cloneRegistry';
import { seedOnboardingTaskIfFirstProject } from '../../onboarding';
import { openFileInEditor } from '../../editorLauncher';
import { getActiveSessions } from '../../ptyManager';
import { endProjectSessions } from '../../ouid/sessions';
import { announce } from '../../chat/homeChat';

/** Projects with running terminal sessions; they refuse to be moved on disk. */
function activeProjectPaths(): Set<string> {
  return new Set(getActiveSessions().map((session) => session.projectPath));
}

async function removeProjectWithCleanup(folderPath: string): Promise<void> {
  invalidateAnalysis(folderPath);
  await clearProjectIcon(folderPath);
  // In this order: a session still starting is refused once its task is gone, and
  // a chat writes its transcript as it stops.
  await removeProject(folderPath);
  await endProjectSessions((projectPath) => projectPath === folderPath);
  getChatRepo().deleteForProject(folderPath);
  void announce();
}

export function registerProjectHandlers(): void {
  typedHandle('get-projects', () => getProjectList());
  typedHandle('get-home-path', () => os.homedir());
  typedHandle('get-hostname', () => os.hostname());
  typedHandle('refresh-projects', () => getProjectList());

  typedHandle('open-file-in-editor', (projectPath, workspaceRoot, filePath, line) =>
    openFileInEditor(projectPath, workspaceRoot, filePath, line),
  );

  typedHandle('create-project', (options) => createAndRegisterProject(options));
  setCloneListeners({
    onChanged: (jobs) => typedPush('clone:changed', jobs, os.homedir()),
    onLanded: (projectPath) => typedPush('clone:landed', projectPath),
  });
  typedHandle('clone:start', (options) => startClone(options));
  typedHandle('clone:list', () => listCloneJobs());
  typedHandle('clone:cancel', (projectPath) => cancelClone(projectPath));
  typedHandle('clone:retry', (projectPath) => retryClone(projectPath));

  typedHandle('projects:get-default-folder', () => getDefaultProjectsDir());
  typedHandle('projects:prepare-folder-change', (newFolder) =>
    prepareProjectsFolderChange(newFolder, activeProjectPaths()),
  );
  typedHandle('projects:apply-folder-change', (newFolder, action) =>
    applyProjectsFolderChange(newFolder, action, {
      activeProjectPaths: activeProjectPaths(),
      removeProject: removeProjectWithCleanup,
    }),
  );

  typedHandle('add-project', (folderPath) => addExistingProject(folderPath));
  typedHandle('init-git-repo', (folderPath, initialCommit) => initGitRepo(folderPath, { initialCommit }));
  typedHandle('remove-project', async (folderPath) => {
    await removeProjectWithCleanup(folderPath);
    return { success: true };
  });
  typedHandle('onboarding:seed-task', async (projectPath) => {
    await seedOnboardingTaskIfFirstProject(projectPath);
    return { success: true };
  });
  typedHandle('reorder-projects', (paths) => reorderProjects(paths));
  typedHandle('settings:set-project-icon-color', (projectPath, color) => setProjectIconColor(projectPath, color));
  typedHandle('project:set-icon', (projectPath, image) => setProjectIcon(projectPath, image));
  typedHandle('project:clear-icon', (projectPath) => clearProjectIcon(projectPath));
}
