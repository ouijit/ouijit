/**
 * CLI project commands via REST API.
 */

import type { Command } from 'commander';
import * as path from 'node:path';
import { get, post } from '../api';
import { printJson } from '../output';

export function registerProjectCommands(parent: Command) {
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
}
