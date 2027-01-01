import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  issueCommandToken,
  issueToken,
  registerStaticToken,
  revokeCommandToken,
  revokeToken,
  type ApiScope,
} from './apiAuth';
import { credentialFileIn, credentialText, sessionsDirIn } from './credentialFile';
import { getLogger } from './logger';
import { getOuidDir, privateDir } from './paths';
import { hostEnv, ouijitSessionEnv, sandboxLaunch, type SandboxTarget } from './sessionEnv';
import { CREDENTIAL_FILE_VARIABLE } from './sandbox/contract';
import { isActiveSandbox, type SandboxLaunch, type SandboxSpec } from './sandbox/types';

const credentialLog = getLogger().scope('credential');

export interface SessionLaunch {
  target: Omit<SandboxTarget, 'sandbox' | 'credentialFile'>;
  /** What the session has besides the user's environment; Ouijit's own variables win over it. */
  env?: (base: Record<string, string>) => Record<string, string> | Promise<Record<string, string>>;
  /** What runs, given the environment it starts from. */
  program: (env: Record<string, string>) => SandboxLaunch | Promise<SandboxLaunch>;
}

/** What is kept of a session that outlives ouid, to give its access back. */
export interface KeptCredential {
  token: string;
  scope: ApiScope;
  /** Absent for a session started when the token was in its environment. */
  tokenInFile?: boolean;
}

/**
 * A session's access to Ouijit, from issue to revoke. Every process that may
 * call Ouijit has to be launched through the one it belongs to.
 *
 * It is a file, and a session is told only where: on macOS any process of the
 * user's, a sandboxed one included, can read another's environment and
 * arguments, and no sandbox can stop it. The file is in ouid's folder, which
 * no sandbox may read but for the one file that is its own.
 */
export class SessionCredential {
  private constructor(
    private readonly id: string,
    readonly kept: KeptCredential,
    private readonly sandbox: SandboxSpec | null,
    readonly file: string,
  ) {
    if (!/^[\w-][\w.-]*$/.test(id)) throw new Error(`Bad session id: ${id}`);
  }

  static issue(id: string, sandbox?: SandboxSpec | null): SessionCredential {
    const scope = isActiveSandbox(sandbox?.provider) ? 'sandbox' : 'host';
    const kept = { token: issueToken(id, scope), scope, tokenInFile: true } as const;
    const credential = new SessionCredential(id, kept, sandbox ?? null, credentialFileIn(getOuidDir(), id));
    try {
      writePrivate(credential.file, credentialText(kept.token));
    } catch (error) {
      credential.revoke();
      throw error;
    }
    return credential;
  }

  /**
   * The one a session still running has had since before ouid restarted. A host
   * session whose token is in its environment gets a new one in a file, which
   * `ouijit` finds by the session's id. A sandboxed one could not read a file it
   * was not granted at launch, so its token stands until it ends, as does that of
   * a host one whose file cannot be written.
   */
  static restore(id: string, kept: KeptCredential, sandbox?: SandboxSpec | null): SessionCredential {
    if (!kept.tokenInFile && kept.scope === 'host') {
      try {
        return SessionCredential.issue(id);
      } catch (error) {
        credentialLog.error('could not move a token to a file', { id, error: String(error) });
      }
    }
    registerStaticToken(kept.token, id, kept.scope);
    return new SessionCredential(id, kept, sandbox ?? null, credentialFileIn(getOuidDir(), id));
  }

  /** Lets go of what sessions that ended without ouid left behind. Call before any is started. */
  static sweep(running: Set<string>): void {
    const dir = sessionsDirIn(getOuidDir());
    const left = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    for (const id of left) if (!running.has(id)) fs.rmSync(path.join(dir, id), { recursive: true, force: true });
  }

  async launch({ target, env, program }: SessionLaunch): Promise<{ launch: SandboxLaunch; cwd: string }> {
    const base = await hostEnv(this.sandbox);
    const own = { ...base, ...(await env?.(base)) };
    const launch = await program({ ...own, ...ouijitSessionEnv(this.id, this.file, own) });
    return sandboxLaunch(launch, { ...target, sandbox: this.sandbox, credentialFile: this.file });
  }

  revoke(): void {
    revokeToken(this.id);
    fs.rmSync(path.dirname(this.file), { recursive: true, force: true });
  }
}

/** The access of one sandboxed command run inside a session, which it does not outlive. */
export class CommandCredential {
  readonly token: string;
  readonly file: string;

  constructor(
    sessionId: string,
    private readonly sandbox?: SandboxSpec,
  ) {
    this.token = issueCommandToken(sessionId, sandbox);
    this.file = commandFile(sessionId, this.token);
    writePrivate(this.file, credentialText(this.token));
  }

  /** Its launch, with only what to add to the environment its caller starts it from. */
  launch(command: Omit<SandboxLaunch, 'env'>, target: SessionLaunch['target']) {
    return sandboxLaunch(
      { ...command, env: { [CREDENTIAL_FILE_VARIABLE]: this.file } },
      { ...target, sandbox: this.sandbox ?? null, credentialFile: this.file },
    );
  }

  /** False if it is not one of the session's, or went with it already. */
  static revoke(sessionId: string, token: string): boolean {
    if (!revokeCommandToken(sessionId, token)) return false;
    fs.rmSync(commandFile(sessionId, token), { force: true });
    return true;
  }
}

function commandFile(sessionId: string, token: string): string {
  const name = createHash('sha256').update(token).digest('hex').slice(0, 16);
  return path.join(path.dirname(credentialFileIn(getOuidDir(), sessionId)), `command-${name}`);
}

function writePrivate(file: string, text: string): void {
  privateDir(path.dirname(file));
  fs.writeFileSync(file, text, { mode: 0o600 });
}
