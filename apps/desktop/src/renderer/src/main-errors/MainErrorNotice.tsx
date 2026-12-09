import { useEffect, useState } from 'react';

import type { MainErrorNotice as Notice } from '../../../shared/main-errors.ts';

// An error of the main process (main/main-errors.ts), in place of Electron's
// native dialog: a quiet line along the bottom of the window, like the update
// notice, with the details to copy into a bug report.
export function MainErrorNotice({ appName }: { appName: string }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    // A change that comes before the first answer is the newer of the two.
    let changed = false;
    window.iskorka.mainErrorNotice().then(
      (loaded) => {
        if (!changed) setNotice(loaded);
      },
      (error: unknown) => console.error('cannot read the main error notice', error),
    );
    const off = window.iskorka.onMainErrorNoticeChange((next) => {
      changed = true;
      setNotice(next);
      setCopied(false);
    });
    return () => {
      changed = true;
      off();
    };
  }, []);
  if (!notice) return null;
  return (
    <div className="notice-line main-error-notice" role="alert" data-testid="main-error-notice">
      <span className="main-error-mark" aria-hidden="true" />
      <span>
        Something went wrong inside {appName}: <span className="main-error-message" data-testid="main-error-message">{notice.message}</span>
        {notice.count > 1 ? (
          <span className="main-error-count" data-testid="main-error-count">
            ×{notice.count}
          </span>
        ) : null}
      </span>
      <button
        type="button"
        data-testid="main-error-copy"
        onClick={() => {
          window.iskorka.copyText(notice.details);
          setCopied(true);
        }}
      >
        {copied ? 'Copied' : 'Copy details'}
      </button>
      <button type="button" className="notice-line-dismiss" data-testid="main-error-dismiss" onClick={() => window.iskorka.dismissMainErrorNotice()}>
        Dismiss
      </button>
    </div>
  );
}
