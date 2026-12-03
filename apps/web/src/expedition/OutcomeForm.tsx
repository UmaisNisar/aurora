import { useEffect, useId, useRef, useState } from 'react';
import { CAMERA, EYE, SKY, type Answers } from './outcomes.ts';

interface Props {
  initial?: Partial<Answers>;
  /** Saves and returns the status line to show. */
  onSave: (a: Answers) => string;
  note: string;
}

function Group<T extends string>({ legend, name, options, value, onPick }: { legend: string; name: string; options: readonly { id: T; label: string }[]; value: T | undefined; onPick: (v: T) => void }) {
  return (
    <fieldset className="xreport__q">
      <legend>{legend}</legend>
      <div className="xreport__row">
        {options.map((o) => (
          <label key={o.id} className="xreport__opt">
            <input type="radio" name={name} value={o.id} checked={value === o.id} onChange={() => onPick(o.id)} />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** "Did you see it?" in the three parts of FORECASTING_METHODOLOGY §12.1. */
export function OutcomeForm({ initial, onSave, note }: Props) {
  const id = useId();
  const [a, setA] = useState<Partial<Answers>>(initial ?? {});
  const [status, setStatus] = useState('');
  const set = (p: Partial<Answers>) => { setA((x) => ({ ...x, ...p })); setStatus(''); };
  const complete = a.eye && a.camera && a.sky ? (a as Answers) : null;
  return (
    <div className="xreport">
      <Group legend="Did you see it with your eyes?" name={`${id}-eye`} options={EYE} value={a.eye} onPick={(eye) => set({ eye })} />
      <Group legend="Did your phone camera show it?" name={`${id}-cam`} options={CAMERA} value={a.camera} onPick={(camera) => set({ camera })} />
      <Group legend="How was the sky?" name={`${id}-sky`} options={SKY} value={a.sky} onPick={(sky) => set({ sky })} />
      <button type="button" className="xbtn xbtn--primary" disabled={!complete} onClick={() => complete && setStatus(onSave(complete))}>Save report</button>
      <p className="xsmall" role="status">{status || note}</p>
    </div>
  );
}

/** Shown on the next open after a live expedition, once its arrival time has passed. Asked once. */
export function NextOpenAsk({ siteName, initial, onSave, onClose, note }: { siteName: string; initial?: Partial<Answers>; onSave: (a: Answers) => string; onClose: () => void; note: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return (
    <dialog ref={ref} className="confirm nextask" aria-labelledby={titleId} onClose={onClose}>
      <h2 id={titleId}>How did it go at {siteName}?</h2>
      <OutcomeForm initial={initial} onSave={onSave} note={note} />
      <button type="button" className="btn nextask__close" onClick={() => ref.current?.close()}>Done</button>
    </dialog>
  );
}
