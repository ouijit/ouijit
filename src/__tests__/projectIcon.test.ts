import { describe, expect, it } from 'vitest';
import { PROJECT_ICON_COLORS, contrastRatio, projectIconInk } from '../utils/projectIcon';

describe('project icon initials', () => {
  it('are readable on every generated color', () => {
    for (const background of PROJECT_ICON_COLORS) {
      expect(contrastRatio(background, projectIconInk(background)), background).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('turn dark on a light color a user picks and light on a dark one', () => {
    expect(projectIconInk('#ffffff')).toBe(projectIconInk('#ffeaa7'));
    expect(projectIconInk('#000000')).toBe(projectIconInk('#1e3a8a'));
    expect(projectIconInk('#ffffff')).not.toBe(projectIconInk('#000000'));
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21);
  });
});
