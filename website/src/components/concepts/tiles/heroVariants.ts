export interface HeroVariantInfo {
  letter: string;
  name: string;
  camera: string;
  ground: string;
  /** Dark on a light page too. */
  alwaysDark?: boolean;
  /** A masked blur over the out-of-focus part of the frame. */
  dof?: boolean;
  grain?: boolean;
}

export const HERO_VARIANTS: HeroVariantInfo[] = [
  {
    letter: 'a',
    name: 'Three-quarter, key light',
    camera: 'Strong three-quarter angle, lying on the ground, focus across the conversation',
    ground: 'Near-black, one key light, grain',
    alwaysDark: true,
    dof: true,
    grain: true,
  },
  {
    letter: 'b',
    name: 'Raking along graphite',
    camera: 'Low and raking along the surface, focus on the near band',
    ground: 'Graphite, light low from the left, grain',
    alwaysDark: true,
    dof: true,
    grain: true,
  },
  {
    letter: 'c',
    name: 'Turned left, wallpaper',
    camera: 'Upright, turned left',
    ground: 'Current wallpaper, soft shadow',
  },
  {
    letter: 'd',
    name: 'Turned right, teal',
    camera: 'Upright, turned right',
    ground: 'Quiet teal, soft shadow',
  },
  {
    letter: 'e',
    name: 'From above, paper',
    camera: 'Seen from above, lying on the ground',
    ground: 'Pale paper, cast shadow',
  },
  {
    letter: 'f',
    name: 'Tilted back, flat dark',
    camera: 'Tilted back from its bottom edge',
    ground: 'Flat dark, contact shadow',
    alwaysDark: true,
  },
  {
    letter: 'g',
    name: 'Slight lean, flat light',
    camera: 'Nearly flat, a slight lean',
    ground: 'Flat light, soft shadow',
  },
  {
    letter: 'h',
    name: 'Close, key light',
    camera: 'Close, overflowing the right and bottom edges, a slight turn',
    ground: 'Near-black, one key light, grain',
    alwaysDark: true,
    grain: true,
  },
  {
    letter: 'i',
    name: 'Further back, graphite',
    camera: 'Further back so most of the window shows, a slight turn',
    ground: 'Graphite, soft shadow',
  },
];
