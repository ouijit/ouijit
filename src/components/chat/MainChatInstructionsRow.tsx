import { useState } from 'react';
import { DEFAULT_HOME_CHAT_INSTRUCTIONS } from '../../chat/homeChatInstructions';
import { FIELD, PRIMARY_BUTTON, ROW_ACTION } from '../scripts/sandboxStyles';
import { QUIET_BUTTON } from '../scripts/LensList';
import { PRODUCT_NAME } from '../../appIdentity';

export function MainChatInstructionsRow({
  instructions,
  onSave,
}: {
  instructions: string;
  onSave: (instructions: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  return (
    <div className="flex flex-col gap-3 px-4 py-3">
      <div className="flex items-center gap-4">
        <div className="flex-1 min-w-0">
          <div className="text-sm text-text-primary">Instructions</div>
          <div className="text-xs text-text-tertiary mt-0.5">
            {editing
              ? `Read at the start of every conversation, after what ${PRODUCT_NAME} tells it about running work here.`
              : instructions === DEFAULT_HOME_CHAT_INSTRUCTIONS
                ? `${PRODUCT_NAME}'s default`
                : 'Edited'}
          </div>
        </div>
        {!editing && (
          <button
            type="button"
            aria-label="Edit instructions"
            className={ROW_ACTION}
            onClick={() => setDraft(instructions)}
          >
            Edit
          </button>
        )}
      </div>
      {editing && (
        <>
          <textarea
            aria-label="Main chat instructions"
            className={`${FIELD} w-full h-[28rem] font-mono text-[12px] leading-relaxed resize-y`}
            value={draft}
            autoFocus
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex items-center justify-end gap-1.5">
            {draft.trim() !== DEFAULT_HOME_CHAT_INSTRUCTIONS && (
              <button
                type="button"
                className={`${ROW_ACTION} mr-auto`}
                onClick={() => setDraft(DEFAULT_HOME_CHAT_INSTRUCTIONS)}
              >
                Restore default
              </button>
            )}
            <button type="button" className={QUIET_BUTTON} onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button
              type="button"
              className={PRIMARY_BUTTON}
              onClick={() => {
                onSave(draft);
                setDraft(null);
              }}
            >
              Save
            </button>
          </div>
        </>
      )}
    </div>
  );
}
