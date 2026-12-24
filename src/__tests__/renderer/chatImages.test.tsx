import { expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatMarkdown, ChatSessionContext } from '../../components/chat/ChatMarkdown';

test('images shown one after another are one set, opened full size and stepped through', () => {
  const md = [
    'The sidebar:',
    '',
    '![one](/tmp/one.png)',
    '',
    'Then the three:',
    '',
    '![a](/tmp/a.png)',
    '![b](/tmp/b.png)',
    '',
    '![c](/tmp/c.png)',
    '',
    'Inline ![d](/tmp/d.png) in a sentence.',
  ].join('\n');
  const { container } = render(<ChatMarkdown text={md} complete />);

  // A blank line between them does not split a set; an image among words stays with them.
  const sets = [...container.querySelectorAll('.chat-images')].map((set) =>
    [...set.querySelectorAll('img')].map((img) => img.getAttribute('alt')),
  );
  expect(sets).toEqual([['one'], ['a', 'b', 'c']]);
  expect(screen.getByAltText('d').closest('p')?.textContent).toContain('in a sentence');

  fireEvent.click(screen.getByAltText('b'));
  const viewer = screen.getByRole('dialog', { name: 'Image' });
  expect(viewer.textContent).toBe('2 of 3');
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(viewer.textContent).toBe('3 of 3');
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(viewer.textContent).toBe('3 of 3');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Image' })).toBeNull();

  // A lone image opens on its own, with nothing to step to.
  fireEvent.click(screen.getByAltText('one'));
  expect(screen.getByRole('dialog', { name: 'Image' }).textContent).toBe('');
});

test('a local image shows the copy its reply kept, or the file as it is now where it kept none, read from the chat it is in', async () => {
  vi.mocked(window.api.chat.keptImage).mockImplementation(async (_id, name) => `data:image/png;base64,${name}`);
  vi.mocked(window.api.chat.localImage).mockImplementation(async (_id, href) => `data:image/png;base64,live${href}`);
  render(
    <ChatSessionContext.Provider value="pty-chat">
      <ChatMarkdown
        text={'![kept](/tmp/shot.png)\n\nAnd ![live](/tmp/new.png) too.'}
        complete
        images={{ '/tmp/shot.png': 'abc.png' }}
      />
    </ChatSessionContext.Provider>,
  );
  await waitFor(() => expect(screen.getByAltText('kept').getAttribute('src')).toBe('data:image/png;base64,abc.png'));
  await waitFor(() =>
    expect(screen.getByAltText('live').getAttribute('src')).toBe('data:image/png;base64,live/tmp/new.png'),
  );
  expect(window.api.chat.keptImage).toHaveBeenCalledWith('pty-chat', 'abc.png');
  expect(window.api.chat.localImage).toHaveBeenCalledWith('pty-chat', '/tmp/new.png');
  expect(window.api.chat.localImage).not.toHaveBeenCalledWith('pty-chat', '/tmp/shot.png');
});
