// The in-page confirmation of the Companies and Staff pages: the question, a button that does it and one that does not. Focus starts
// on "Cancel"; Escape cancels. Never the browser's confirm().
import { useEffect, useRef } from 'react';

export interface ConfirmText { question: string; confirmLabel: string; danger: boolean }

export function Confirm({ confirmation, onCancel, onConfirm }: { confirmation: ConfirmText; onCancel: () => void; onConfirm: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, [confirmation]);
  return (
    <div className="confirm" role="alertdialog" aria-labelledby="confirm-question" onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}>
      <p id="confirm-question">{confirmation.question}</p>
      <div className="row">
        <button type="button" className={confirmation.danger ? 'danger' : undefined} onClick={onConfirm}>{confirmation.confirmLabel}</button>
        <button type="button" ref={cancel} className="secondary" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
