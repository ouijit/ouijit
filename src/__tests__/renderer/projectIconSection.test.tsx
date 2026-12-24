import { describe, test, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent, waitFor, screen } from '@testing-library/react';
import { ProjectIconSection } from '../../components/scripts/ProjectIconSection';
import { ProjectAvatar } from '../../components/ProjectAvatar';
import { useAppStore } from '../../stores/appStore';
import type { Project } from '../../types';

const PATH = '/projects/app';
const ICON_URL = 'ouijit-icon://project/abc.png';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

let stored: Project;

/** The main process as the panel sees it: a PNG or JPEG becomes the icon, anything else is refused. */
function fakeMainProcess() {
  vi.mocked(window.api.refreshProjects).mockImplementation(async () => [stored]);
  vi.mocked(window.api.setProjectIconColor).mockImplementation(async (_path, color) => {
    stored = { ...stored, iconColor: color ?? undefined };
    return { success: true };
  });
  vi.mocked(window.api.setProjectIcon).mockImplementation(async (_path, image) => {
    if (image[0] !== 0x89 && image[0] !== 0xff) {
      return { success: false, problem: 'format', error: 'Not a PNG or JPEG image' };
    }
    stored = { ...stored, iconUrl: ICON_URL };
    return { success: true };
  });
  vi.mocked(window.api.clearProjectIcon).mockImplementation(async () => {
    stored = { ...stored, iconUrl: undefined };
    return { success: true };
  });
}

function file(bytes: Uint8Array, name: string, type: string): File {
  const f = new File([bytes], name, { type });
  // jsdom's File has no arrayBuffer().
  Object.defineProperty(f, 'arrayBuffer', { value: async () => bytes.buffer });
  return f;
}

const imageInput = () => screen.getByLabelText('Project image') as HTMLInputElement;
const colorRow = () => screen.queryByLabelText('Icon color');

describe('a project icon', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stored = { name: 'My App', path: PATH, iconColor: '#123456' };
    useAppStore.getState().setProjects([stored]);
    fakeMainProcess();
  });

  test('is the initial on the color until an image is set, and again once it is removed', async () => {
    const { container } = render(<ProjectIconSection projectPath={PATH} />);
    const tile = () => render(<ProjectAvatar project={useAppStore.getState().projects[0]} />).container;

    expect(tile().textContent).toBe('M');
    expect(tile().querySelector('img')).toBeNull();
    expect(colorRow()).not.toBeNull();
    expect(screen.getByText('A PNG or JPEG, cropped to a square.')).toBeTruthy();

    fireEvent.change(imageInput(), {
      target: { files: [file(new TextEncoder().encode('hello'), 'notes.txt', 'text/plain')] },
    });
    expect(await screen.findByText('That file can’t be used. Choose a PNG or JPEG.')).toBeTruthy();
    expect(useAppStore.getState().projects[0].iconUrl).toBeUndefined();

    fireEvent.change(imageInput(), {
      target: { files: [file(new Uint8Array(10 * 1024 * 1024 + 1), 'huge.png', 'image/png')] },
    });
    expect(await screen.findByText('That image is over 10 MB.')).toBeTruthy();
    expect(window.api.setProjectIcon).toHaveBeenCalledTimes(1);

    fireEvent.change(imageInput(), { target: { files: [file(PNG, 'logo.png', 'image/png')] } });
    await waitFor(() => expect(useAppStore.getState().projects[0].iconUrl).toBe(ICON_URL));
    expect(window.api.setProjectIcon).toHaveBeenLastCalledWith(PATH, PNG);
    expect(screen.getByText('Shown in place of the initial.')).toBeTruthy();
    expect(colorRow()).toBeNull();
    expect(container.querySelector('img')?.getAttribute('src')).toBe(ICON_URL);
    expect(tile().querySelector('img')?.getAttribute('src')).toBe(ICON_URL);
    expect(tile().textContent).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(useAppStore.getState().projects[0].iconUrl).toBeUndefined());
    expect(tile().textContent).toBe('M');
    expect((colorRow() as HTMLInputElement).value).toBe('#123456');
  });

  test('harmonizes every color to one lightness, keeps gray gray, and insets only a transparent image', () => {
    const avatar = (project: Parameters<typeof ProjectAvatar>[0]['project']) =>
      render(<ProjectAvatar project={project} />).container.firstElementChild as HTMLElement;
    const letter = (tile: HTMLElement) => tile.lastElementChild as HTMLElement;

    const pink = avatar({ name: 'heckasick', iconColor: '#ff0088' });
    const orange = avatar({ name: 'prntc', iconColor: '#ff6600' });
    const gray = avatar({ name: 'scratch-editor', iconColor: '#b5b5b5' });
    const automatic = avatar({ name: 'odd jobs' });
    expect([pink, orange, gray, automatic].map((tile) => letter(tile).textContent)).toEqual(['H', 'P', 'S', 'O']);

    const ink = (tile: HTMLElement) => letter(tile).style.color;
    const hue = (tile: HTMLElement) => ink(tile).match(/ ([\d.]+) \/ 1\)$/)?.[1];
    for (const tile of [pink, orange, automatic]) {
      expect(ink(tile)).toMatch(/^oklch\(var\(--avatar-ink-l\) var\(--avatar-ink-c\) [\d.]+ \/ 1\)$/);
      expect(tile.style.background).toMatch(/^oklch\(var\(--avatar-fill-l\) var\(--avatar-fill-c\) [\d.]+ \/ 0\.16\)$/);
    }
    expect(new Set([pink, orange, automatic].map(hue)).size).toBe(3);
    expect(ink(gray)).toMatch(/^oklch\(var\(--avatar-ink-l\) 0\.008 /);

    const opaque = avatar({ name: 'amulet', iconUrl: ICON_URL, iconTransparent: false });
    const transparent = avatar({ name: 'meza', iconColor: '#28f0ae', iconUrl: ICON_URL, iconTransparent: true });
    for (const tile of [opaque, transparent]) {
      expect(tile.textContent).toBe('');
      expect(tile.style.background).toBe('');
      expect(tile.classList).toContain('bg-surface');
    }
    expect([...opaque.querySelector('img')!.classList]).toEqual(
      expect.arrayContaining(['w-full', 'h-full', 'object-cover']),
    );
    expect([...transparent.querySelector('img')!.classList]).toEqual(
      expect.arrayContaining(['w-3/4', 'h-3/4', 'object-contain']),
    );

    expect(pink.style.width).toBe('16px');
    const large = render(<ProjectAvatar project={{ name: 'heckasick', iconColor: '#ff0088' }} size={32} />).container
      .firstElementChild as HTMLElement;
    expect([large.style.width, large.style.borderRadius, letter(large).style.fontSize]).toEqual([
      '32px',
      '9px',
      '18px',
    ]);
  });

  test('takes a dropped file, and its color still persists and goes back to Automatic', async () => {
    render(<ProjectIconSection projectPath={PATH} />);
    const row = screen.getByText('Image').closest('div')!.parentElement!;

    fireEvent.dragEnter(row);
    expect(screen.getByText('Drop to use it as the icon.')).toBeTruthy();
    // jsdom has no DragEvent; a MouseEvent carries relatedTarget the same way.
    const leave = (to: Element | null) =>
      fireEvent(row, new MouseEvent('dragleave', { bubbles: true, relatedTarget: to }));
    leave(screen.getByText('Image'));
    expect(screen.getByText('Drop to use it as the icon.')).toBeTruthy();
    leave(null);
    expect(screen.queryByText('Drop to use it as the icon.')).toBeNull();
    fireEvent.dragEnter(row);
    fireEvent.drop(row, { dataTransfer: { files: [file(PNG, 'logo.png', 'image/png')] } });
    await waitFor(() => expect(useAppStore.getState().projects[0].iconUrl).toBe(ICON_URL));

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(colorRow()).not.toBeNull());

    fireEvent.change(colorRow()!, { target: { value: '#abcdef' } });
    await waitFor(() => expect(window.api.setProjectIconColor).toHaveBeenCalledWith(PATH, '#abcdef'));
    fireEvent.click(await screen.findByText('Automatic'));
    await waitFor(() => expect(window.api.setProjectIconColor).toHaveBeenLastCalledWith(PATH, null));
  });
});
