import {
  issueCommandToken,
  issueToken,
  registerStaticToken,
  revokeCommandToken,
  revokeToken,
  type ApiScope,
} from './apiAuth';
import { hostEnv, ouijitSessionEnv, sandboxLaunch, type SandboxTarget } from './sessionEnv';
import { isActiveSandbox, type SandboxLaunch, type SandboxSpec } from './sandbox/types';

export interface SessionLaunch {
  target: Omit<SandboxTarget, 'sandbox'>;
  /** What the session has besides the user's environment; Ouijit's own variables win over it. */
  env?: (base: Record<string, string>) => Record<string, string> | Promise<Record<string, string>>;
  /** What runs, given the environment it starts from. */
  program: (env: Record<string, string>) => SandboxLaunch | Promise<SandboxLaunch>;
}

/**
 * A session's access to Ouijit, from issue to revoke. Every process that may
 * call Ouijit is launched through the one it belongs to, so how the access is
 * handed over is decided here alone.
 */
export class SessionCredential {
  private constructor(
    private readonly id: string,
    readonly token: string,
    readonly scope: ApiScope,
    private readonly sandbox: SandboxSpec | null,
    private readonly take: () => boolean,
  ) {}

  static issue(id: string, sandbox?: SandboxSpec | null): SessionCredential {
    const scope = isActiveSandbox(sandbox?.provider) ? 'sandbox' : 'host';
    return SessionCredential.of(id, issueToken(id, scope), scope, sandbox);
  }

  /** The one a session still running was given before ouid restarted. */
  static restore(id: string, token: string, scope: ApiScope, sandbox?: SandboxSpec | null): SessionCredential {
    registerStaticToken(token, id, scope);
    return SessionCredential.of(id, token, scope, sandbox);
  }

  /** For one sandboxed command run inside the session `id`; it dies with that session at the latest. */
  static issueForCommand(id: string, sandbox: SandboxSpec): SessionCredential {
    const token = issueCommandToken(id, sandbox);
    return new SessionCredential(id, token, 'sandbox', sandbox, () => revokeCommandToken(id, token));
  }

  private static of(id: string, token: string, scope: ApiScope, sandbox?: SandboxSpec | null): SessionCredential {
    return new SessionCredential(id, token, scope, sandbox ?? null, () => {
      revokeToken(id);
      return true;
    });
  }

  async launch({ target, env, program }: SessionLaunch): Promise<{ launch: SandboxLaunch; cwd: string }> {
    const base = await hostEnv(this.sandbox);
    const own = { ...base, ...(await env?.(base)) };
    const launch = await program({ ...own, ...ouijitSessionEnv(this.id, this.token, own) });
    return sandboxLaunch(launch, { ...target, sandbox: this.sandbox });
  }

  /** `launch` for a command its caller starts from an environment it already has: only what to add to that. */
  wrap(command: Omit<SandboxLaunch, 'env'>, target: Omit<SandboxTarget, 'sandbox'>) {
    return sandboxLaunch({ ...command, env: { OUIJIT_API_TOKEN: this.token } }, { ...target, sandbox: this.sandbox });
  }

  /** False if it was already taken back. */
  revoke(): boolean {
    return this.take();
  }
}
