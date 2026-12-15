import { AppWindow, Braces, Files, ListOrdered, Menu, Package, Play, Settings, Square, Variable } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { MouseEvent } from 'react';

import type { RunnerState } from '../engine/use-runner.ts';
import { useHeld } from '../engine/use-held.ts';

export type SidePanelId = 'drafts' | 'snippets' | 'packages' | 'environment';

const ICON_SIZE = 18;
const ICON_STROKE = 1.6;

interface ActivityButtonProps {
  icon: LucideIcon;
  label: string;
  testId: string;
  pressed?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}

function ActivityButton({ icon: Icon, label, testId, pressed, onClick }: ActivityButtonProps) {
  return (
    <button
      type="button"
      className="activity-button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      data-testid={testId}
      // Keeps focus in the editor, so typing goes on after a click here.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} />
    </button>
  );
}

interface ActivityBarProps {
  /** Run status of the active draft. */
  runStatus: RunnerState['status'];
  onRun: () => void;
  onStop: () => void;
  panel: SidePanelId | null;
  onTogglePanel: (panel: SidePanelId) => void;
  /** Absent when the output pane is hidden (inline mode). */
  chronological?: boolean;
  onToggleChronological: () => void;
  /** Absent unless the shown draft runs in a page (Browser): whether its web view is shown. */
  webView?: boolean;
  onToggleWebView: () => void;
  /** Windows and Linux have no visible menu bar in a frameless window. */
  onOpenMenu?: (x: number, y: number) => void;
  onOpenSettings: () => void;
  /** The shortcuts shown in the buttons' tooltips, as the user set them; '' for none. */
  shortcuts: { run: string; stop: string; settings: string };
}

const withShortcut = (label: string, shortcut: string): string => (shortcut ? `${label} (${shortcut})` : label);

// The strip of icons on the left: run and stop, the side panels, settings.
export function ActivityBar({
  runStatus,
  onRun,
  onStop,
  panel,
  onTogglePanel,
  chronological,
  onToggleChronological,
  webView,
  onToggleWebView,
  onOpenMenu,
  onOpenSettings,
  shortcuts,
}: ActivityBarProps) {
  // Stop only once a run has gone a moment: a rerun while typing ends at once and would flash it.
  const running = useHeld(runStatus === 'running');
  return (
    <nav className="activity-bar" aria-label="Activity">
      {onOpenMenu ? (
        <ActivityButton
          icon={Menu}
          label="Menu"
          testId="activity-menu"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            onOpenMenu(Math.round(box.right), Math.round(box.top));
          }}
        />
      ) : null}
      <button
        type="button"
        className={running ? 'activity-button activity-run activity-running' : 'activity-button activity-run'}
        title={running ? withShortcut('Stop', shortcuts.stop) : withShortcut('Run', shortcuts.run)}
        aria-label={running ? 'Stop' : 'Run'}
        data-testid="run-button"
        data-status={runStatus}
        onMouseDown={(event) => event.preventDefault()}
        onClick={running ? onStop : onRun}
      >
        {running ? <Square size={ICON_SIZE} strokeWidth={ICON_STROKE} /> : <Play size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
      </button>
      <span className="activity-separator" />
      <ActivityButton icon={Files} label="Drafts" testId="activity-drafts" pressed={panel === 'drafts'} onClick={() => onTogglePanel('drafts')} />
      <ActivityButton icon={Braces} label="Snippets" testId="activity-snippets" pressed={panel === 'snippets'} onClick={() => onTogglePanel('snippets')} />
      <ActivityButton icon={Package} label="Packages" testId="activity-packages" pressed={panel === 'packages'} onClick={() => onTogglePanel('packages')} />
      <ActivityButton
        icon={Variable}
        label="Environment variables"
        testId="activity-environment"
        pressed={panel === 'environment'}
        onClick={() => onTogglePanel('environment')}
      />
      {webView === undefined ? null : <ActivityButton icon={AppWindow} label="Web view" testId="web-view-toggle" pressed={webView} onClick={onToggleWebView} />}
      {chronological === undefined ? null : (
        <ActivityButton
          icon={ListOrdered}
          label="Output in the order it appeared"
          testId="output-order-toggle"
          pressed={chronological}
          onClick={onToggleChronological}
        />
      )}
      <span className="activity-spacer" />
      <ActivityButton icon={Settings} label={withShortcut('Settings', shortcuts.settings)} testId="activity-settings" onClick={onOpenSettings} />
    </nav>
  );
}
