/** One session, by its terminal's or chat's id; a task; or, without a task number, a whole project. */
export type EndedScope = { sessionId: string } | { projectPath: string; taskNumber?: number };

export interface SessionsEnded {
  scope: EndedScope;
  /** Sessions in it that go on: a done hook's terminal. */
  kept: string[];
}

/** Whether the session `id`, at `at`, is one `scope` covers. */
export function inScope(scope: EndedScope, id: string, at: EndedScope): boolean {
  if ('sessionId' in scope) return scope.sessionId === id;
  if (!('projectPath' in at) || at.projectPath !== scope.projectPath) return false;
  return scope.taskNumber === undefined || at.taskNumber === scope.taskNumber;
}
