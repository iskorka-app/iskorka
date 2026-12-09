import { useEffect, useState } from 'react';

import { INSTALL_COMMAND } from '../../../shared/updates.ts';
import type { UpdateNotice as Notice } from '../../../shared/updates.ts';

interface UpdateNoticeProps {
  appName: string;
  /** Restart to update: the page settles unsaved file tabs first, as on a quit. */
  onRestart: () => void;
}

function noticeText(notice: Notice, appName: string): string {
  switch (notice.kind) {
    case 'checking':
      return 'Checking for updates…';
    case 'available':
      // install.sh stops while the app runs: replacing a running app breaks it.
      return `${appName} ${notice.version} is out. Quit ${appName}, then run in Terminal:`;
    case 'downloading':
      return `Downloading ${appName} ${notice.version}…`;
    case 'ready':
      return `${appName} ${notice.version} is ready.`;
    case 'latest':
      return `${appName} ${notice.version} is the latest version.`;
    case 'failed':
      return 'Could not check for updates. Check the connection and try again.';
  }
}

// What main's update checks found (main/updates.ts): a quiet line along the
// bottom of the window, under the code and the output rather than over them,
// and gone once answered.
export function UpdateNotice({ appName, onRestart }: UpdateNoticeProps) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    // A change that comes before the first answer is the newer of the two.
    let changed = false;
    window.iskorka.updateNotice().then(
      (loaded) => {
        if (!changed) setNotice(loaded);
      },
      (error: unknown) => console.error('cannot read the update notice', error),
    );
    const off = window.iskorka.onUpdateNoticeChange((next) => {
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
  const update = notice.kind === 'available' || notice.kind === 'ready';
  return (
    <div className="update-notice" role="status" data-testid="update-notice" data-kind={notice.kind}>
      <span data-testid="update-notice-text">{noticeText(notice, appName)}</span>
      {notice.kind === 'available' ? (
        <>
          <code className="update-notice-command" data-testid="update-command">
            {INSTALL_COMMAND}
          </code>
          <button
            type="button"
            data-testid="update-copy"
            onClick={() => {
              window.iskorka.copyText(INSTALL_COMMAND);
              setCopied(true);
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button type="button" data-testid="update-whats-new" onClick={() => window.iskorka.openLink(notice.url)}>
            What’s new
          </button>
        </>
      ) : null}
      {notice.kind === 'ready' ? (
        <button type="button" data-testid="update-restart" onClick={onRestart}>
          Restart to update
        </button>
      ) : null}
      <button type="button" className="update-notice-dismiss" data-testid="update-dismiss" onClick={() => window.iskorka.dismissUpdateNotice()}>
        {update ? 'Later' : 'Dismiss'}
      </button>
    </div>
  );
}
