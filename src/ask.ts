import type { SandboxSpec } from './sandbox/types';

/** What `ouijit ask run` asks the user to run on the host, resolved before the user sees it. */
export interface AskRun {
  command: string;
  /** The project script it names, if it named one. */
  scriptName?: string;
  cwd: string;
  /** A script the command runs that the agent could have written, as the user is shown it. */
  file?: {
    path: string;
    /** As much of it as is shown: all of it, unless it is `cut`. */
    contents: string;
    size: number;
    /** Longer than is shown. */
    cut?: boolean;
    /** Not text, so nothing of it is shown. */
    binary?: boolean;
    /** Too large to copy, so the file itself runs, and can change after it is read. */
    uncopied?: boolean;
  };
  /** The command as it runs: `command` with that script swapped for a copy the agent cannot change. */
  runCommand?: string;
  /** Answer once the run ends, rather than once it is asked. */
  wait?: boolean;
  /** A page to open in a browser tab on the asker's card rather than a command to run; `command` is the url. */
  url?: string;
  /** A shell to open beside the asker's card rather than a command to run; `command` is the shell. */
  shell?: boolean;
  /** Where it runs when not on the host: a sandbox other than the asker's own. */
  sandbox?: SandboxSpec;
}

/** What approving it does, as its button says. */
export function askVerb(ask: AskRun): 'Open' | 'Run' {
  return ask.url || ask.shell ? 'Open' : 'Run';
}

/** Where it runs, for the line under it. */
export function askPlace(ask: AskRun): string {
  if (!ask.sandbox) return 'on your computer';
  return ask.sandbox.provider === 'custom' ? 'in the Custom sandbox' : 'in the sandbox';
}

/**
 * An ask waiting on the user. Held in the main process, so it survives a
 * reload and any window can answer it.
 */
export interface Decision {
  id: string;
  /** What asked: a terminal, a task's chat, or one of Chat's conversations. */
  from: string;
  at: number;
  kind: 'ask';
  ask: AskRun;
  message?: string;
  /** Chat asked from a sandbox. A card's sandbox is read off the card. */
  sandboxed?: boolean;
}

export type DecisionChoice = { kind: 'run'; privately?: boolean } | { kind: 'decline' };

/**
 * Where an ask is: waiting on the user, running, ended, declined, or opened
 * in a tab beside the asker's card, which is as far as Ouijit follows a shell
 * or a page.
 */
export type AskState = 'pending' | 'running' | 'exited' | 'declined' | 'opened';

/** An ask as its asker hears it. Run privately, it learns how the run ended and nothing it printed. */
export type AskAnswer =
  | { id: string; status: Exclude<AskState, 'exited'> }
  | { id: string; status: 'exited'; exitCode: number | null; stopped?: boolean; output: string }
  | { id: string; status: 'exited'; exitCode: number | null; stopped?: boolean; private: true };

/** How a run the window started ended, as it reports it: nothing printed when it ran privately. */
export interface AskRunEnd {
  exitCode: number | null;
  output: string;
  /** The user pressed Stop, whatever it then exited with. */
  stopped?: boolean;
}
