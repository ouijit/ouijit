// British English, which puts no comma before the "or".
const LIST = new Intl.ListFormat('en-GB', { type: 'disjunction' });

/** `a, b or c`. */
export function oneOf(words: readonly string[]): string {
  return LIST.format(words);
}
