/** Words that can stand before a command's program without being it. */
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{']);
/** Programs that run another, with the options of theirs that take a separate value. */
const RUNNERS = new Map([
  ['arch', []],
  ['caffeinate', []],
  ['command', []],
  ['env', ['-u', '-C']],
  ['exec', ['-a']],
  ['nice', []],
  ['nohup', []],
  ['stdbuf', []],
  ['sudo', ['-u']],
  ['time', []],
  ['timeout', []],
] as [string, string[]][]);
const SHELL = /^(ba|z|da|k|fi)?sh$/;
const ASSIGNMENT = /^\w+=/;
/** An option, a number such as a timeout's, or a name in capitals, such as a signal's. */
const RUNNER_ARGUMENT = /^(-|\d|[A-Z_]+$)/;

/**
 * The names of the programs a shell command line runs, so far as it can be read
 * without running it: those in subshells, substitutions and a shell's `-c`
 * included, and quoted text, comments and heredocs not mistaken for any.
 */
export function shellPrograms(source: string): string[] {
  const programs: string[] = [];
  let at = 0;

  const substitution = (char: string): boolean => {
    if (char === '`') commands('`');
    else if (char === '$' && source[at] === '(') {
      at++;
      commands(')');
    } else return false;
    return true;
  };

  const doubleQuoted = (): string => {
    let text = '';
    while (at < source.length) {
      const char = source[at++];
      if (char === '"') break;
      if (char === '\\') text += source[at++] ?? '';
      else if (!substitution(char)) text += char;
    }
    return text;
  };

  const commands = (close?: string): void => {
    let words: string[] = [];
    let word: string | undefined;
    let redirected = false;
    const heredocs: string[] = [];
    const endWord = () => {
      if (word === undefined) return;
      if (!redirected) words.push(word);
      redirected = false;
      word = undefined;
    };
    const endCommand = () => {
      endWord();
      programs.push(...programOf(words));
      words = [];
      redirected = false;
    };

    while (at < source.length) {
      const char = source[at++];
      if (char === close) break;
      if (char === '\\') {
        const next = source[at++] ?? '';
        if (next !== '\n') word = (word ?? '') + next;
      } else if (char === "'") {
        const end = source.indexOf("'", at);
        word = (word ?? '') + source.slice(at, end === -1 ? undefined : end);
        at = end === -1 ? source.length : end + 1;
      } else if (char === '"') {
        word = (word ?? '') + doubleQuoted();
      } else if (char === '#' && word === undefined) {
        const end = source.indexOf('\n', at);
        at = end === -1 ? source.length : end;
      } else if (char === '(') {
        endCommand();
        commands(')');
      } else if (char === '<' || char === '>') {
        if (/^\d+$/.test(word ?? '')) word = undefined;
        endWord();
        const heredoc = char === '<' && /^<-?[ \t]*(['"]?)([^\s'"<>|&;()]+)\1/.exec(source.slice(at));
        if (heredoc) {
          heredocs.push(heredoc[2].replaceAll('\\', ''));
          at += heredoc[0].length;
        } else {
          while ('<>&|'.includes(source[at] ?? ' ')) at++;
          redirected = true;
        }
      } else if (char === '\n') {
        endCommand();
        for (const end of heredocs.splice(0)) {
          while (at < source.length) {
            const newline = source.indexOf('\n', at);
            const line = source.slice(at, newline === -1 ? undefined : newline);
            at = newline === -1 ? source.length : newline + 1;
            if (line.trim() === end) break;
          }
        }
      } else if (';&|)'.includes(char)) {
        endCommand();
      } else if (/\s/.test(char)) {
        endWord();
      } else {
        const substituted = substitution(char);
        word = (word ?? '') + (substituted ? '' : char);
      }
    }
    endCommand();
  };

  commands();
  return programs;
}

function programOf(words: string[]): string[] {
  let at = 0;
  while (at < words.length) {
    const name = words[at].split('/').pop()!;
    if (KEYWORDS.has(name) || ASSIGNMENT.test(words[at])) at++;
    else if (RUNNERS.has(name)) {
      const valued = RUNNERS.get(name)!;
      at++;
      // `command -v` only looks a program up.
      if (name === 'command' && /^-[vV]$/.test(words[at] ?? '')) return [name];
      while (at < words.length && RUNNER_ARGUMENT.test(words[at])) at += valued.includes(words[at]) ? 2 : 1;
    } else if (SHELL.test(name)) {
      const inline = words.findIndex((word, index) => index > at && /^-\w*c$/.test(word));
      return inline === -1 ? [name] : shellPrograms(words[inline + 1] ?? '');
    } else return [name];
  }
  return [];
}
