/**
 * Follow a drag that resizes columns, from a mousedown until the button is up.
 * The resize cursor holds for the whole drag, whatever the pointer passes over.
 *
 * A release over a browser tab, or outside the window, never reaches this
 * document, so the first move back without the button held ends the drag too,
 * as does the window losing focus. Returns what ends it early.
 */
export function dragColumns(onMove: (clientX: number) => void, onEnd?: () => void): () => void {
  const root = document.documentElement;
  root.classList.add('pane-resizing');
  const move = (event: MouseEvent) => {
    if (event.buttons === 0) end();
    else onMove(event.clientX);
  };
  const end = () => {
    root.classList.remove('pane-resizing');
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', end);
    window.removeEventListener('blur', end);
    onEnd?.();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', end);
  window.addEventListener('blur', end);
  return end;
}
