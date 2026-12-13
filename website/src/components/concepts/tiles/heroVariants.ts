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
  /** The site's prism desk wash as the ground. */
  wash?: boolean;
  /** The live hero's own turn and framing instead of a camera rig. */
  live?: boolean;
}

export const HERO_VARIANTS: HeroVariantInfo[] = [
  {
    letter: 'j',
    name: 'Current, site colors',
    camera: "The live hero's turn, framing and shadow",
    ground: "The site's prism desk wash, warm-tinted shadow",
    wash: true,
    live: true,
  },
  {
    letter: 'k',
    name: 'Three-quarter, site colors',
    camera: "A's three-quarter angle, lying on the ground, focus across the conversation",
    ground: "The site's prism desk wash, lit from the lower left and falling off to the top",
    wash: true,
    dof: true,
  },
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
