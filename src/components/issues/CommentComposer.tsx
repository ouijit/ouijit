import { useState } from 'react';
import { Avatar } from './Avatar';

interface CommentComposerProps {
  /** Who is writing, for the face beside the box. Absent until the source knows. */
  viewer?: string;
  viewerAvatarUrl?: string;
  /**
   * Posts the comment and refreshes whatever is open. False leaves the text in
   * the box, so a failed post is not also a lost comment.
   */
  onPost: (body: string) => Promise<boolean>;
  /** Closes the item, with the box's text as its closing comment. True clears the box, as for a post. */
  onClose?: (comment: string) => Promise<boolean>;
  /** The close button's label while the box is empty. */
  closeLabel?: string;
}

/**
 * The comment box, over any source. What posting means is the caller's: GitHub
 * keeps pull request conversation on the issue thread, Linear has its own
 * mutation, and only they know what to reload afterwards.
 */
export function CommentComposer({ viewer, viewerAvatarUrl, onPost, onClose, closeLabel }: CommentComposerProps) {
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState<'posting' | 'closing' | null>(null);
  const hasText = body.trim() !== '';

  const run = async (kind: 'posting' | 'closing', action: (body: string) => Promise<boolean>) => {
    if (busy) return;
    setBusy(kind);
    try {
      if (await action(body)) setBody('');
    } finally {
      setBusy(null);
    }
  };
  const post = () => {
    if (hasText) void run('posting', onPost);
  };

  return (
    <div className="flex gap-3">
      {viewer && <Avatar login={viewer} url={viewerAvatarUrl} size={26} className="mt-1" />}
      <div className="flex-1 min-w-0 flex flex-col items-start gap-2">
        <textarea
          rows={3}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) post();
            if (e.key === 'Escape') {
              // Claim it, or the panel's own Escape handler closes the pull
              // request out from under a comment being written.
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
          placeholder="Leave a comment"
          className="field resize-y"
        />
        {(hasText || onClose) && (
          <div className="flex gap-2">
            {onClose && (
              <button
                type="button"
                className="btn-secondary btn-compact"
                disabled={busy != null}
                onClick={() => void run('closing', onClose)}
              >
                {busy === 'closing' ? 'Closing…' : hasText ? 'Close with comment' : closeLabel}
              </button>
            )}
            {hasText && (
              <button type="button" className="btn-primary btn-compact" disabled={busy != null} onClick={post}>
                {busy === 'posting' ? 'Posting…' : 'Comment'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
