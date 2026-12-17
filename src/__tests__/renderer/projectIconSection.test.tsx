import { describe, test, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent, waitFor, screen } from '@testing-library/react';
import { ProjectIconSection } from '../../components/scripts/ProjectIconSection';
import { ProjectTile } from '../../components/ProjectTile';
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

  test('is the initials on the color until an image is set, and again once it is removed', async () => {
    const { container } = render(<ProjectIconSection projectPath={PATH} />);
    const tile = () => render(<ProjectTile project={useAppStore.getState().projects[0]} />).container;

    expect(tile().textContent).toBe('MA');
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
    expect(screen.getByText('Shown in place of the initials.')).toBeTruthy();
    expect(colorRow()).toBeNull();
    expect(container.querySelector('img')?.getAttribute('src')).toBe(ICON_URL);
    expect(tile().querySelector('img')?.getAttribute('src')).toBe(ICON_URL);
    expect(tile().textContent).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(useAppStore.getState().projects[0].iconUrl).toBeUndefined());
    expect(tile().textContent).toBe('MA');
    expect((colorRow() as HTMLInputElement).value).toBe('#123456');
  });

  test('draws an image edge to edge in its badge, with nothing laid over it', () => {
    const { container } = render(<ProjectTile project={{ name: 'My App', iconUrl: ICON_URL }} />);
    const badge = container.firstElementChild as HTMLElement;
    const img = badge.querySelector('img')!;

    expect(badge.classList).toContain('w-4');
    expect(badge.classList).toContain('h-4');
    expect(badge.classList).toContain('overflow-hidden');
    expect([...badge.children]).toEqual([img]);
    expect([...img.classList]).toEqual(expect.arrayContaining(['w-full', 'h-full', 'object-cover']));
    expect(badge.querySelector('[class*="ring"]')).toBeNull();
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
