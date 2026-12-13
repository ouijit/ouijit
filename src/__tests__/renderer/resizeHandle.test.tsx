import { describe, test, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

import { ResizeHandle } from '../../components/common/ResizeHandle';

function handle() {
  return screen.getByRole('separator');
}

function renderHandle(overrides: Partial<React.ComponentProps<typeof ResizeHandle>> = {}) {
  const onWidth = vi.fn();
  const result = render(<ResizeHandle width={300} onWidth={onWidth} min={200} max={500} {...overrides} />);
  return { ...result, onWidth };
}

describe('ResizeHandle', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test('a drag reports widths, stops at the limits, and ends when released, or when the release went elsewhere', () => {
    const onResizing = vi.fn();
    const { onWidth } = renderHandle({ onResizing });
    const resizing = () => document.documentElement.classList.contains('pane-resizing');

    fireEvent.mouseDown(handle(), { clientX: 400 });
    // The cursor holds, and no text selection sweeps across what is behind it.
    expect(resizing()).toBe(true);
    expect(onResizing).toHaveBeenLastCalledWith(true);

    fireEvent.mouseMove(document, { clientX: 460, buttons: 1 });
    expect(onWidth).toHaveBeenLastCalledWith(360);
    fireEvent.mouseMove(document, { clientX: 4000, buttons: 1 });
    expect(onWidth).toHaveBeenLastCalledWith(500);
    fireEvent.mouseMove(document, { clientX: -4000, buttons: 1 });
    expect(onWidth).toHaveBeenLastCalledWith(200);

    fireEvent.mouseUp(document);
    expect(resizing()).toBe(false);
    expect(onResizing).toHaveBeenLastCalledWith(false);
    // Otherwise the pane keeps resizing as the pointer wanders the window.
    onWidth.mockClear();
    fireEvent.mouseMove(document, { clientX: 800, buttons: 1 });
    expect(onWidth).not.toHaveBeenCalled();

    // Released over a browser tab, the release never arrives: coming back with the button up ends it.
    fireEvent.mouseDown(handle(), { clientX: 400 });
    fireEvent.mouseMove(document, { clientX: 420, buttons: 0 });
    expect(resizing()).toBe(false);
    expect(onWidth).not.toHaveBeenCalled();

    // As does the window losing focus mid-drag.
    fireEvent.mouseDown(handle(), { clientX: 400 });
    fireEvent.blur(window);
    expect(resizing()).toBe(false);
    fireEvent.mouseMove(document, { clientX: 460, buttons: 1 });
    expect(onWidth).not.toHaveBeenCalled();
  });

  test('double-clicking returns to the default width', () => {
    const { onWidth } = renderHandle({ width: 480, defaultWidth: 320 });

    fireEvent.doubleClick(handle());
    expect(onWidth).toHaveBeenCalledWith(320);
  });

  test('arrow keys resize it without a pointer', () => {
    const { onWidth } = renderHandle();

    fireEvent.keyDown(handle(), { key: 'ArrowRight' });
    expect(onWidth).toHaveBeenLastCalledWith(316);
    fireEvent.keyDown(handle(), { key: 'ArrowLeft' });
    expect(onWidth).toHaveBeenLastCalledWith(284);
    fireEvent.keyDown(handle(), { key: 'End' });
    expect(onWidth).toHaveBeenLastCalledWith(500);
    fireEvent.keyDown(handle(), { key: 'Home' });
    expect(onWidth).toHaveBeenLastCalledWith(200);
  });

  test('it says how wide the pane is', () => {
    renderHandle({ label: 'Resize the list' });

    const separator = handle();
    expect(separator.getAttribute('aria-valuenow')).toBe('300');
    expect(separator.getAttribute('aria-valuemin')).toBe('200');
    expect(separator.getAttribute('aria-valuemax')).toBe('500');
    expect(separator.getAttribute('aria-label')).toBe('Resize the list');
  });
});
