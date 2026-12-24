import { useCallback, useEffect, useState } from 'react';
import { DialogOverlay } from './DialogOverlay';
import { useUIStore } from '../../stores/uiStore';

interface ConfirmDialogProps {
  title: string;
  lines: string[];
  confirmLabel: string;
  cancelByDefault?: boolean;
  onClose: (confirmed: boolean) => void;
}

export function ConfirmDialog({ title, lines, confirmLabel, cancelByDefault, onClose }: ConfirmDialogProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    requestAnimationFrame(() => setVisible(true));
  }, []);

  const dismiss = useCallback(
    (confirmed: boolean) => {
      setVisible(false);
      setTimeout(() => onClose(confirmed), 200);
    },
    [onClose],
  );

  return (
    <DialogOverlay visible={visible} onDismiss={() => dismiss(false)} maxWidth={440}>
      <h2 data-testid="dialog-title" className="text-lg font-semibold text-text-primary mb-3">
        {title}
      </h2>
      <ul className="flex flex-col gap-1.5 text-sm text-text-secondary">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <div className="flex gap-2 justify-end mt-5">
        <button
          data-testid="dialog-cancel"
          className={cancelByDefault ? 'btn-primary' : 'btn-secondary'}
          autoFocus={cancelByDefault}
          onClick={() => dismiss(false)}
        >
          Cancel
        </button>
        <button
          data-testid="dialog-confirm"
          className={cancelByDefault ? 'btn-secondary' : 'btn-primary'}
          autoFocus={!cancelByDefault}
          onClick={() => dismiss(true)}
        >
          {confirmLabel}
        </button>
      </div>
    </DialogOverlay>
  );
}

/** What `requestConfirm` asks, one at a time. */
export function ConfirmPrompts() {
  const request = useUIStore((s) => s.confirmQueue[0]);
  if (!request) return null;
  return (
    <ConfirmDialog
      key={request.id}
      title={request.title}
      lines={request.lines}
      confirmLabel={request.confirmLabel}
      cancelByDefault={request.cancelByDefault}
      onClose={(confirmed) => useUIStore.getState().resolveConfirm(request.id, confirmed)}
    />
  );
}
