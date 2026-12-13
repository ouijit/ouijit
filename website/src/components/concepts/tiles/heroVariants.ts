export interface HeroVariantInfo {
  letter: string;
  name: string;
  camera: string;
  ground: string;
  wash: 'prism' | 'iris';
}

export const HERO_VARIANTS: HeroVariantInfo[] = [
  {
    letter: 'e',
    name: 'From above, site colors',
    camera: 'Seen from above, lying on the ground',
    ground: "The site's prism desk wash, plum-tinted cast shadow",
    wash: 'prism',
  },
  {
    letter: 'm',
    name: 'From above, blue',
    camera: 'Seen from above, lying on the ground',
    ground: "The site's iris wash without its green end, indigo-tinted cast shadow",
    wash: 'iris',
  },
];
