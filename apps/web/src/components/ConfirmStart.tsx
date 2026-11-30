import { useEffect, useId, useRef } from 'react';
import type { Site } from '@aurora/core';

export interface ConfirmStartProps {
  /** The site the user tried to start an expedition to; null = closed. */
  site: Site | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Starting an expedition to a site posted as closed at night needs an explicit "Start anyway". The
 * dialog quotes the site's own access note, so the user decides with the rule in front of them.
 */
export function ConfirmStart({ site, onCancel, onConfirm }: ConfirmStartProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const open = site !== null;
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog ref={ref} className="confirm" aria-labelledby={titleId} onClose={onCancel}>
      <h2 id={titleId}>Closed at night · not recommended</h2>
      <p>{site ? `${site.name} has posted hours that close it at night:` : ''}</p>
      <blockquote>{site?.access.note ?? ''}</blockquote>
      <p className="confirm__small">Check the rules before you go. You may be asked to leave or be ticketed.</p>
      <div className="confirm__btns">
        <button type="button" className="btn" onClick={onCancel} autoFocus>Cancel</button>
        <button type="button" className="btn btn--warn" onClick={onConfirm}>Start anyway</button>
      </div>
    </dialog>
  );
}
