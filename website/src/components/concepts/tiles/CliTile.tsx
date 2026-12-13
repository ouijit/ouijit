import { useEffect, useRef, useState } from 'react';
import { TerminalCardView } from '../../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderView, TerminalHeaderName } from '../../../ouijit-ui/components/terminal/TerminalHeaderView';
import { BranchLabel } from '../../demo/stackParts';

interface Command {
  title: string;
  command: string;
  output: string[];
}

/* Each command and its JSON as the CLI reference documents them. */
const COMMANDS: Command[] = [
  {
    title: 'Create a task and start an agent on it.',
    command: 'ouijit task create-and-start "Cut cold start time" --agent claude',
    output: ['{"success": true, "task": {"taskNumber": 15, "branch": "cut-cold-start-time-15"}}'],
  },
  {
    title: 'Read what another session shows.',
    command: 'ouijit session read capture-chat-14 --lines 3',
    output: [
      '{"sessionId": "capture-chat-14", "alternateScreen": false,',
      ' "text": "✓ worktree cleanup (30 runs)\\n30 passed (4.1s)\\n❯ "}',
    ],
  },
  {
    title: 'Read the notes you left on the diff.',
    command: 'ouijit diff notes --task 13',
    output: [
      '[{"id": "n1", "path": "src/taskLifecycle.ts", "startLine": 88, "line": 88, "side": "RIGHT",',
      '  "body": "does this survive sign-out? add a test"}]',
    ],
  },
  {
    title: 'Link you straight to a line in the diff.',
    command: 'ouijit link diff src/taskLifecycle.ts:88',
    output: ['{"url": "ouijit://ouijit/tasks/13/diff/src/taskLifecycle.ts:88"}'],
  },
  {
    title: 'Ask you to run what the sandbox stops.',
    command: 'ouijit ask run -m "Needs the network" --wait -- npx playwright install chromium',
    output: ['{"command": "npx playwright install chromium", "id": "ask-3", "status": "exited", "exitCode": 0}'],
  },
];

const TYPE_MS = 22;
const HOLD_MS = 4200;

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const q = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(q.matches);
    const on = () => setReduced(q.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return reduced;
}

export default function CliTile() {
  const [active, setActive] = useState(0);
  const [typed, setTyped] = useState(COMMANDS[0].command.length);
  const [auto, setAuto] = useState(true);
  const reduced = useReducedMotion();
  const root = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const [ran, setRan] = useState<number[]>([]);

  const select = (i: number, byHand: boolean) => {
    if (byHand) setAuto(false);
    if (typed >= COMMANDS[active].command.length) setRan((list) => [...list, active].slice(-3));
    setActive(i);
    setTyped(reduced ? COMMANDS[i].command.length : 0);
  };

  const full = COMMANDS[active].command.length;
  useEffect(() => {
    if (!visible) return;
    if (typed < full) {
      const t = setTimeout(() => setTyped((n) => n + 1), TYPE_MS);
      return () => clearTimeout(t);
    }
    if (!auto || reduced) return;
    const t = setTimeout(() => select((active + 1) % COMMANDS.length, false), HOLD_MS);
    return () => clearTimeout(t);
  }, [typed, full, visible, auto, active, reduced]);

  const cmd = COMMANDS[active];
  const done = typed >= full;

  return (
    <div ref={root} className="ct-cli">
      <ol className="ct-cli-list">
        {COMMANDS.map((c, i) => (
          <li key={c.command} className={i === active ? 'is-open' : undefined}>
            <button type="button" onClick={() => select(i, true)} aria-expanded={i === active}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {c.title}
            </button>
            <div className="ct-cli-code">
              <code>
                <span className="ct-cli-bin">ouijit</span>
                {c.command.slice('ouijit'.length)}
              </code>
            </div>
          </li>
        ))}
      </ol>
      <div className="ct-cli-term">
        <TerminalCardView isActive>
          <TerminalHeaderView
            status={done ? 'ready' : 'thinking'}
            isActive
            nameContent={<TerminalHeaderName label="Cut cold start time" />}
            branchContent={<BranchLabel branch="cut-cold-start-time-15" />}
          />
          <div className="flex-1 min-h-0 px-4 py-3 font-mono text-[12px] leading-[1.7] text-ink/85 overflow-hidden">
            <div className="text-ink/40">~/Ouijit/worktrees/ouijit/T-15</div>
            {ran.map((i, k) => (
              <div key={`${k}-${i}`} className="mb-2">
                <div className="whitespace-pre-wrap break-all">
                  <span className="text-accent">❯</span> {COMMANDS[i].command}
                </div>
                {COMMANDS[i].output.map((line) => (
                  <div key={line} className="text-ink/50 whitespace-pre-wrap break-all">
                    {line}
                  </div>
                ))}
              </div>
            ))}
            <div className="whitespace-pre-wrap break-all">
              <span className="text-accent">❯</span> {cmd.command.slice(0, typed)}
              {!done && <span className="terminal-cursor" />}
            </div>
            {done && (
              <>
                {cmd.output.map((line) => (
                  <div key={line} className="text-ink/50 whitespace-pre-wrap break-all">
                    {line}
                  </div>
                ))}
                <div>
                  <span className="text-accent">❯</span> <span className="terminal-cursor" />
                </div>
              </>
            )}
          </div>
        </TerminalCardView>
      </div>
    </div>
  );
}
