export const SETUP = 0.36;
const ORBIT = 0.9;

export const timing = (at: number, setup: number, think: number): [string, string][] => [
  ['--think-at', `${(at + setup).toFixed(2)}s`],
  ['--think', `${think.toFixed(2)}s`],
  ['--done-at', `${(at + setup + think).toFixed(2)}s`],
  ['--orbits', `${Math.ceil(think / ORBIT) + 1}`],
];
