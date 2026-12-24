import type { CSSProperties } from 'react';

// `npm run capture` writes every scene at this size, in both themes.
const WIDTH = 2784;
const HEIGHT = 1824;

interface Props {
  /** A scene in scripts/capture/run.mjs, e.g. "kanban". */
  name: string;
  alt: string;
  className?: string;
  style?: CSSProperties;
  fetchPriority?: 'high' | 'low' | 'auto';
  /** For a scene also captured at 3x: how wide it is drawn, as `sizes`. */
  hero?: string;
}

/** A capture in the page's theme. Both variants are in the markup and site.css
 *  hides one by `data-theme`, so the right one paints first and a lazy image
 *  that stays hidden is never fetched. */
export function Screenshot({ name, alt, className, style, fetchPriority, hero }: Props) {
  return (
    <>
      {(['light', 'dark'] as const).map((theme) => (
        <img
          key={theme}
          className={`shot shot--${theme}${className ? ` ${className}` : ''}`}
          src={`/assets/screenshots/${name}-${theme}.png`}
          srcSet={
            hero &&
            `/assets/screenshots/${name}-${theme}.png ${WIDTH}w, /assets/screenshots/${name}-${theme}@3x.png ${WIDTH * 1.5}w`
          }
          sizes={hero}
          alt={alt}
          width={WIDTH}
          height={HEIGHT}
          loading="lazy"
          decoding="async"
          fetchPriority={fetchPriority}
          style={style}
        />
      ))}
    </>
  );
}
