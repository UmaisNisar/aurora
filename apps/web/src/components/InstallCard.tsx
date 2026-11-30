import { useState } from 'react';
import { readJson, writeJson } from '../lib/storage.ts';
import { Icon } from '../chrome/Chrome.tsx';

const KEY = 'aurora.installCard.v1';

/** iOS has no install event, so Safari users get instructions once (UX_DESIGN section 9). */
function shouldShow(): boolean {
  if (readJson(KEY, (v) => v === 'dismissed', false)) return false;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return ios && !standalone;
}

export function InstallCard({ hidden }: { hidden: boolean }) {
  const [show, setShow] = useState(shouldShow);
  if (!show || hidden) return null;
  return (
    <div className="install glass chrome" role="note" aria-label="Install Aurora">
      <p>
        <strong>Add Aurora to your Home Screen</strong>
        <span>Tap Share <Icon d="M12 3v12M8 7l4-4 4 4M6 11v9h12v-9" />, then “Add to Home Screen”.</span>
      </p>
      <button
        type="button"
        onClick={() => {
          writeJson(KEY, 'dismissed');
          setShow(false);
        }}
      >
        Not now
      </button>
    </div>
  );
}
