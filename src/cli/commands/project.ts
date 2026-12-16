/**
 * CLI project commands via REST API.
 */

import type { Command } from 'commander';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { del, get, post, put, projectQuery } from '../api';
import { printError, printJson } from '../output';
import {
  MAX_PROJECT_ICON_BYTES,
  MAX_PROJECT_ICON_MB,
  MAX_PROJECT_ICON_MEGAPIXELS,
  PROJECT_ICON_TOO_LARGE,
} from '../../utils/projectIcon';

export function registerProjectCommands(parent: Command, requireProject: () => Promise<string>) {
  const project = parent.command('project').description('Manage projects');

  project
    .command('list')
    .description('List all registered projects')
    .action(async () => {
      const projects = await get('/api/projects');
      printJson(projects);
    });

  project
    .command('create')
    .description('Create a new project in your projects folder: a folder with a git repo, added to Ouijit')
    .argument('<name>', 'the project folder name')
    .option('--machine <name>', "in that machine's projects folder, by the name it shows under or its host")
    .action(async (name: string, options: { machine?: string }) => {
      printJson(await post('/api/projects', { name, machine: options.machine }));
    });

  project
    .command('add')
    .description('Add an existing git repo to Ouijit as a project')
    .argument('<path>', 'the project folder, or ssh://<host>/<path> on a machine')
    .action(async (folder: string) => {
      const target = folder.startsWith('ssh://') ? folder : path.resolve(folder);
      printJson(await post('/api/projects/add', { path: target }));
    });

  const icon = project.command('icon').description("Set or clear the project's image");

  icon
    .command('set')
    .description(
      `Use a PNG or JPEG, up to ${MAX_PROJECT_ICON_MB} MB and ${MAX_PROJECT_ICON_MEGAPIXELS} megapixels, as the project icon, cropped to a square`,
    )
    .argument('<file>', 'the image file')
    .action(async (file: string) => {
      if ((await fs.stat(file)).size > MAX_PROJECT_ICON_BYTES) printError(PROJECT_ICON_TOO_LARGE);
      const image = (await fs.readFile(file)).toString('base64');
      printJson(await put(`/api/projects/icon${projectQuery(await requireProject())}`, { image }));
    });

  icon
    .command('clear')
    .description("Go back to the project's initials on its color")
    .action(async () => {
      printJson(await del(`/api/projects/icon${projectQuery(await requireProject())}`));
    });
}
