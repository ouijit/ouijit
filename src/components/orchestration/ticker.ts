type Drawer = (t: number) => boolean;

const drawers = new Set<Drawer>();
let frame = 0;

function tick(t: number): void {
  frame = 0;
  let moving = false;
  for (const draw of drawers) if (draw(t)) moving = true;
  if (moving) frame = requestAnimationFrame(tick);
}

/** One animation frame for every showing Overview, running only while one of them moves. */
export function wake(): void {
  if (!frame && drawers.size) frame = requestAnimationFrame(tick);
}

export function addDrawer(draw: Drawer): () => void {
  drawers.add(draw);
  wake();
  return () => {
    drawers.delete(draw);
    if (!drawers.size && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}
