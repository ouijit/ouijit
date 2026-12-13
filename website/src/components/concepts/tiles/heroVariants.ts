export interface HeroVariantInfo {
  letter: string;
  name: string;
  camera: string;
  ground: string;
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
    letter: 'a',
    name: 'Three-quarter, key light',
    camera: 'Strong three-quarter angle, lying on the ground, focus across the conversation',
    ground: 'One key light from the lower left, grain',
    dof: true,
    grain: true,
  },
  {
    letter: 'e',
    name: 'From above, paper',
    camera: 'Seen from above, lying on the ground',
    ground: 'Paper, cast shadow',
  },
  {
    letter: 'l',
    name: 'From above, site colors',
    camera: "E's view from above, lying on the ground",
    ground: "The site's prism desk wash, plum-tinted cast shadow",
    wash: true,
  },
  {
    letter: 'f',
    name: 'Tilted back, flat ground',
    camera: 'Tilted back from its bottom edge',
    ground: 'Flat, contact shadow',
  },
  {
    letter: 'g',
    name: 'Slight lean, flat ground',
    camera: 'Nearly flat, a slight lean',
    ground: 'Flat, soft shadow',
  },
  {
    letter: 'k',
    name: 'Three-quarter, site colors',
    camera: "A's three-quarter angle, lying on the ground, focus across the conversation",
    ground: "The site's prism desk wash, lit from the lower left and falling off to the top",
    wash: true,
    dof: true,
  },
];
