/* The camera was set on a 1440×900 frame. In a row of the homepage it is
   scaled to fit this one, so nothing pinned to the sheet is cut off;
   narrower, to cover it. */
const rows = matchMedia('(min-width: 1101px)');
const fit = (el: HTMLElement) => {
  const { width, height } = el.getBoundingClientRect();
  const scale = rows.matches ? Math.min : Math.max;
  el.style.setProperty('--vs', String(scale(width / 1440, height / 900)));
};
const ro = new ResizeObserver((entries) => entries.forEach((e) => fit(e.target as HTMLElement)));
document.querySelectorAll<HTMLElement>('[data-plate-frame]').forEach((f) => {
  fit(f);
  ro.observe(f);
});

/* The pinned things lean a little toward the pointer, eased, and settle back when it leaves. */
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
  document.querySelectorAll<HTMLElement>('[data-plate]').forEach((plate) => {
    const pins = [...plate.querySelectorAll<HTMLElement>('.ct-plate-dof--pins .ct-pinned')];
    const put = (k: string, v: string) => pins.forEach((p) => p.style.setProperty(k, v));
    let tx = 0,
      ty = 0,
      x = 0,
      y = 0,
      raf = 0;
    const step = () => {
      x += (tx - x) * 0.08;
      y += (ty - y) * 0.08;
      put('--px', x.toFixed(4));
      put('--py', y.toFixed(4));
      raf = Math.abs(tx - x) + Math.abs(ty - y) > 0.002 ? requestAnimationFrame(step) : 0;
    };
    const aim = (nx: number, ny: number) => {
      tx = nx;
      ty = ny;
      if (!raf) raf = requestAnimationFrame(step);
    };
    plate.addEventListener('pointermove', (e) => {
      const r = plate.getBoundingClientRect();
      aim(((e.clientX - r.left) / r.width) * 2 - 1, ((e.clientY - r.top) / r.height) * 2 - 1);
    });
    plate.addEventListener('pointerleave', () => aim(0, 0));

    /* Scrolling moves them too, each by its own depth: -1 as the plate enters at the bottom, 1 as it leaves at the top. */
    let sTarget = 0,
      sNow = 0,
      sRaf = 0;
    const sStep = () => {
      sNow += (sTarget - sNow) * 0.12;
      put('--sy', sNow.toFixed(4));
      sRaf = Math.abs(sTarget - sNow) > 0.001 ? requestAnimationFrame(sStep) : 0;
    };
    const onScroll = () => {
      const r = plate.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) return;
      sTarget = Math.max(-1, Math.min(1, (innerHeight / 2 - (r.top + r.height / 2)) / ((innerHeight + r.height) / 2)));
      if (!sRaf) sRaf = requestAnimationFrame(sStep);
    };
    addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  });
}
