export interface HeroVariantInfo {
  letter: string;
  name: string;
  perspective: string;
  subject: string;
  background: string;
  light: string;
  /** Dark on a light page too. */
  alwaysDark?: boolean;
}

export const HERO_VARIANTS: HeroVariantInfo[] = [
  {
    letter: 'a',
    name: 'Raking puck board',
    perspective: 'Low and raking',
    subject: 'Board, as pucks',
    background: 'Near-black, one key light',
    light: 'Depth of field, soft shadow, grain',
    alwaysDark: true,
  },
  {
    letter: 'b',
    name: 'Chat under spotlight',
    perspective: 'Strong off-axis, macro on the conversation',
    subject: 'Chat conversation',
    background: 'One soft spotlight on dark',
    light: 'Depth of field, soft shadow, grain',
    alwaysDark: true,
  },
  {
    letter: 'c',
    name: 'Terminal stack overhead',
    perspective: 'Top-down, receding',
    subject: 'Terminal card stack',
    background: 'Near-black, key light and falloff',
    light: 'No depth of field, soft shadow, grain',
    alwaysDark: true,
  },
  {
    letter: 'd',
    name: 'Diff note macro, warm',
    perspective: 'Strong off-axis, macro on the note',
    subject: 'Diff with a note',
    background: 'Warm neutral sweep',
    light: 'Depth of field, soft shadow, grain',
  },
  {
    letter: 'e',
    name: 'Flat window on paper',
    perspective: 'Straight on and flat',
    subject: 'Chat window',
    background: 'Pale paper, soft cast shadow',
    light: 'No depth of field, soft shadow, clean',
  },
  {
    letter: 'f',
    name: 'Composer close-up',
    perspective: 'Straight on, macro on the composer',
    subject: 'Chat composer and its task list',
    background: 'Plain flat tone',
    light: 'No depth of field, soft shadow, clean',
  },
  {
    letter: 'g',
    name: 'Lifted card, window behind',
    perspective: 'Slight turn, two depths, focus on the near one',
    subject: 'Chat and board together',
    background: 'Current wallpaper',
    light: 'Depth of field, soft shadow, grain',
  },
  {
    letter: 'h',
    name: 'Task list, hard light',
    perspective: 'Strong off-axis, macro on the task list',
    subject: 'Sidebar task list',
    background: 'Graphite, flat',
    light: 'No depth of field, hard shadow, clean',
  },
  {
    letter: 'i',
    name: 'Flat board on teal',
    perspective: 'Straight on and flat',
    subject: 'Board, as the app draws it',
    background: 'Quiet teal, flat',
    light: 'No depth of field, soft shadow, clean',
  },
];
