/**
 * OSC 133 ; D ; <exit_code> ST is emitted by our shell-integration precmd hook
 * after each command. Lets the renderer learn the prior command's exit code
 * without the PTY having to die. ST is either BEL (\x07) or ESC \\. OSC 0 is
 * the window title the shell sets.
 *
 * Codes outside POSIX's plausible range (signals as negatives, statuses 0–255)
 * are dropped — the parser is the trust boundary between raw PTY bytes and
 * renderer state, and an OSC-injected `99999999` shouldn't be coerced into a
 * meaningful "error" verdict.
 */
const OSC = /\x1b\](0|133);([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
const UNFINISHED_LIMIT = 4096;

export interface OscRead {
  exitCodes: number[];
  titles: string[];
}

/**
 * Reads one terminal's output as it arrives. A PTY read can end anywhere, even
 * inside a sequence, so the unfinished end of one chunk is read with the next.
 */
export function oscReader(): (data: string) => OscRead {
  let unfinished = '';
  return (data) => {
    const text = unfinished + data;
    const read: OscRead = { exitCodes: [], titles: [] };
    let end = 0;
    for (const match of text.matchAll(OSC)) {
      end = match.index + match[0].length;
      if (match[1] === '0') {
        read.titles.push(match[2]);
        continue;
      }
      const exit = /^D;(-?\d+)$/.exec(match[2]);
      const code = exit ? parseInt(exit[1], 10) : NaN;
      if (Number.isFinite(code) && code >= -255 && code <= 255) read.exitCodes.push(code);
    }
    unfinished = unfinishedOsc(text.slice(end));
    return read;
  };
}

function unfinishedOsc(rest: string): string {
  const start = rest.lastIndexOf('\x1b]');
  if (start !== -1 && !/\x07|\x1b\\/.test(rest.slice(start))) {
    return rest.length - start > UNFINISHED_LIMIT ? '' : rest.slice(start);
  }
  return rest.endsWith('\x1b') ? '\x1b' : '';
}
