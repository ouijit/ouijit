import type { TaskStatus } from '../db/repos/taskRepo';
import type { EventFilter, PrChange, Trigger } from './definition';
import { scheduleWords } from './schedule';

export const COLUMN_WORDS: Record<TaskStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  in_review: 'In review',
  done: 'Done',
};

const CHANGE_WORDS: Record<PrChange, string> = {
  'review-requested': 'asks for your review',
  reviewed: 'gets a review',
  commented: 'gets a comment',
  checks: 'finishes its checks',
  merged: 'is merged',
};

function eventWords(filter: EventFilter, projectName: (path: string) => string): string {
  const where = filter.project ? projectName(filter.project) : 'any project';
  switch (filter.on) {
    case 'task-moved':
      return `A task in ${where} moves${filter.to ? ` to ${COLUMN_WORDS[filter.to]}` : ''}`;
    case 'turn-ended':
      return `A chat in ${where} finishes a turn`;
    case 'asked':
      return `A chat in ${where} asks`;
    case 'hook-failed':
      return `A${filter.hook ? ` ${filter.hook}` : ''} hook fails in ${where}`;
    case 'pr-changed':
      return `${filter.mine ? 'One of your pull requests' : 'A pull request'} in ${where} ${filter.change ? CHANGE_WORDS[filter.change] : 'changes'}`;
  }
}

export function triggerWords(trigger: Trigger, projectName: (path: string) => string): string {
  if (trigger.kind === 'schedule') return `Every ${scheduleWords(trigger)}`;
  if (trigger.kind === 'event') return eventWords(trigger, projectName);
  return 'When it’s called';
}
