import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { Ref } from 'react';
import { createPortal } from 'react-dom';

import type { Entry } from '@iskorka/engine-protocol';

import { isGleamEnvironment, isJsEnvironment, runsInPage, runsOnBeam } from '../../../shared/drafts.ts';
import type { Environment } from '../../../shared/drafts.ts';
import type { OutputOrder, Settings } from '../../../shared/settings.ts';
import { useLineActions } from '../editor/line-actions.ts';
import type { monaco } from '../editor/monaco.ts';
import { useRunErrorMarker } from '../editor/run-error-marker.ts';
import { useRunDiagnosticMarkers } from '../editor/run-diagnostic-markers.ts';
import { BeamPreparing, useBeamWaiting } from './BeamPreparing.tsx';
import type { Notation } from '../output/format-value.ts';
import { ValueNotationContext } from '../output/value-notation.ts';
import { useRunner } from '../engine/use-runner.ts';
import type { RunError, RunnerState } from '../engine/use-runner.ts';
import { ChronologicalOutput } from '../output/ChronologicalOutput.tsx';
import { splitEntries } from '../output/entries.ts';
import { EntryMenuProvider } from '../output/EntryMenu.tsx';
import { isHiddenEntry } from '../output/format-value.ts';
import { useInlineValues } from '../output/inline-values.ts';
import { LinelessOutput } from '../output/LinelessOutput.tsx';
import { OutputPane } from '../output/OutputPane.tsx';
import { RunPill } from '../output/RunPill.tsx';
import { useHeld } from '../engine/use-held.ts';
import { InspectEntryContext, InspectErrorContext, ValueInspector } from '../output/ValueInspector.tsx';
import { WebViewSlot } from '../layout/WebViewSlot.tsx';
import { WebViewSplitter } from '../layout/WebViewSplitter.tsx';
import type { Inspected } from '../output/ValueInspector.tsx';
import { loopGuardOf } from '../settings/loop-guard.ts';

// Autorun waits for a short pause in typing.
const AUTO_RUN_DEBOUNCE_MS = 150;

export interface DraftSessionControls {
  runNow: () => void;
  stop: () => void;
}

interface DraftSessionProps {
  draftId: string;
  code: string;
  logpoints: readonly number[];
  /** A folder the user chose to run the draft in; absent for the draft's own folder. */
  workingDirectory: string | undefined;
  environment: Environment;
  /** The order of this tab's output: its own, or the setting's. */
  outputOrder: OutputOrder;
  active: boolean;
  editor: monaco.editor.IStandaloneCodeEditor | null;
  controlsRef: Ref<DraftSessionControls>;
  /** Under the editor: output without a line goes here when the output pane is hidden (inline mode). */
  editorFooterSlot: HTMLElement | null;
  settings: Settings;
  /** The page of a Browser draft must not cover the window now (a dialog is open, the pane splitter is dragged). */
  webViewHidden: boolean;
  onWebViewShareChange: (share: number) => void;
  /** The toggle hid the page of a Browser draft; this brings it back. */
  onShowWebView: () => void;
  /** Every draft reports its run status: the Run button and the tabs show it. */
  onRunStatus: (draftId: string, status: RunnerState['status']) => void;
}

// One per open draft, mounted while the draft is open: its runner (and engine
// host) keeps working in the background, only the active one is shown.
export function DraftSession({
  draftId,
  code,
  logpoints,
  workingDirectory,
  environment,
  outputOrder,
  active,
  editor,
  controlsRef,
  editorFooterSlot,
  settings,
  webViewHidden,
  onWebViewShareChange,
  onShowWebView,
  onRunStatus,
}: DraftSessionProps) {
  // A restored Elixir tab starts its VM when it is first shown: at ten Elixir
  // tabs the VMs of hidden ones delayed the active tab's first value by
  // 0.55-0.7 s, and each costs ~60 MiB. JS tabs connect at once; their hosts
  // cost nothing at start.
  const [shown, setShown] = useState(active);
  if (active && !shown) setShown(true);
  const { state, run, stop, runOf, expand } = useRunner(draftId, workingDirectory, environment, { connect: isJsEnvironment(environment) || shown });
  useEffect(() => onRunStatus(draftId, state.status), [draftId, onRunStatus, state.status]);
  // The inspected entry stays open across runs; its handles then answer that the values are gone.
  const [inspected, setInspected] = useState<(Inspected & { key: number }) | null>(null);
  const inspect = useCallback((entry: Entry) => setInspected((current) => ({ kind: 'entry', entry, runId: runOf(entry), key: (current?.key ?? 0) + 1 })), [runOf]);
  const inspectError = useCallback((error: RunError) => setInspected((current) => ({ kind: 'error', error, runId: runOf(error), key: (current?.key ?? 0) + 1 })), [runOf]);
  const closeInspector = useCallback(() => setInspected(null), []);
  const autoRunTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Settings are read when a run starts; changing them does not rerun the code.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const inputRef = useRef({ code, logpoints });
  inputRef.current = { code, logpoints };
  const isFirstInputRef = useRef(true);
  // Only the JS engine has a loop guard (the others' capabilities say `loopGuard: false`): an Elixir or Gleam tab is not sent one.
  const guardsLoopsRef = useRef(isJsEnvironment(environment));
  guardsLoopsRef.current = isJsEnvironment(environment);
  const runWith = useCallback(
    (input: { code: string; logpoints: readonly number[] }) => run({ ...input, loopGuard: guardsLoopsRef.current ? loopGuardOf(settingsRef.current) : undefined }),
    [run],
  );

  // A restored draft shows its output right away; later edits (code or
  // logpoints) wait for the debounce.
  useEffect(() => {
    clearTimeout(autoRunTimerRef.current);
    if (isFirstInputRef.current) {
      isFirstInputRef.current = false;
      if (code.trim()) runWith({ code, logpoints });
      return;
    }
    autoRunTimerRef.current = setTimeout(() => runWith({ code, logpoints }), AUTO_RUN_DEBOUNCE_MS);
  }, [code, logpoints, runWith]);

  useEffect(() => () => clearTimeout(autoRunTimerRef.current), []);

  // Stop also drops a pending autorun; otherwise a Stop pressed right after
  // typing would be followed by the debounced run starting the code again.
  const stopNow = useCallback(() => {
    clearTimeout(autoRunTimerRef.current);
    stop();
  }, [stop]);

  const runNow = useCallback(() => {
    clearTimeout(autoRunTimerRef.current);
    runWith(inputRef.current);
  }, [runWith]);

  useImperativeHandle(controlsRef, () => ({ runNow, stop: stopNow }), [runNow, stopNow]);

  // Another folder means a new engine host there; the code runs again in it.
  const folderRef = useRef(workingDirectory);
  useEffect(() => {
    if (folderRef.current === workingDirectory) return;
    folderRef.current = workingDirectory;
    runNow();
  }, [workingDirectory, runNow]);
  // Another environment means a new engine host (the previous one and its run
  // go with it); the code runs again in the new one.
  const environmentRef = useRef(environment);
  useEffect(() => {
    if (environmentRef.current === environment) return;
    environmentRef.current = environment;
    runNow();
  }, [environment, runNow]);
  // Installed packages changed: the shown draft runs again, as does any draft
  // whose last run failed, which a package may have been missing for.
  const rerunOnPackagesRef = useRef(false);
  rerunOnPackagesRef.current = active || state.error !== null;
  useEffect(
    () =>
      window.iskorka.onPackagesChange(() => {
        if (rerunOnPackagesRef.current) runNow();
      }),
    [runNow],
  );
  // Gleam's packages: only Gleam drafts import them.
  const gleamDraftRef = useRef(false);
  gleamDraftRef.current = isGleamEnvironment(environment);
  useEffect(
    () =>
      window.iskorka.onGleamPackagesChange(() => {
        if (gleamDraftRef.current && rerunOnPackagesRef.current) runNow();
      }),
    [runNow],
  );
  // An Elixir or Gleam tab has no TypeScript worker: the run's syntax errors and the compiler's warnings are its checks.
  const ownChecks = !isJsEnvironment(environment);
  const elixir = environment === 'beam';
  const gleam = isGleamEnvironment(environment);
  // The previous run's error has no marker once the run has gone a moment: a marker cannot look stale.
  const longRun = useHeld(state.status === 'running');
  useRunErrorMarker(active ? editor : null, state.stale.error && longRun ? null : state.error, ownChecks);
  useRunDiagnosticMarkers(active && ownChecks ? editor : null, state.diagnostics, elixir ? 'Elixir' : 'Gleam');
  const { outputMode, showUndefined } = settings;
  const entries = useMemo(() => splitEntries(state.entries, showUndefined), [state.entries, showUndefined]);
  const chronological = useMemo(
    () => (outputOrder === 'chronological' ? state.entries.filter((entry) => !isHiddenEntry(entry, showUndefined)) : []),
    [state.entries, outputOrder, showUndefined],
  );
  const inlineEditor = active && outputMode !== 'panel' ? editor : null;
  // Elixir's notation for an Elixir tab's values, Gleam's for a Gleam tab's.
  const notation: Notation = elixir ? 'elixir' : gleam ? 'gleam' : 'js';
  useInlineValues(inlineEditor, { byLine: entries.byLine, error: state.error, dropped: state.dropped, stale: state.stale, notation, wrap: settings.wordWrap });
  const lineActions = useLineActions(active ? editor : null);
  // While Elixir is being found or built its banner says why nothing runs; the pill waits.
  const beamWaiting = useBeamWaiting(runsOnBeam(environment));
  const pill = beamWaiting ? null : <RunPill state={state} onStop={stopNow} />;
  // While the web view's splitter is dragged, the page follows it on release (the pointer would be lost over the page).
  const [webViewPreview, setWebViewPreview] = useState<number | null>(null);

  if (!active) return null;
  // The page of a Browser draft under its output, so the output
  // keeps facing its lines from the top; in inline mode it fills the pane.
  const showsWebView = runsInPage(environment) && settings.showWebView;
  const webViewShare = webViewPreview ?? settings.webViewShare;
  const webViewSlot = (fill: boolean) => (
    <WebViewSlot draftId={draftId} share={fill ? null : webViewShare} hidden={webViewHidden || webViewPreview !== null} />
  );
  // A page the toggle hid says so where it was; otherwise it is gone without a trace.
  const hiddenWebView =
    runsInPage(environment) && !settings.showWebView ? (
      <div className="web-view-hidden" data-testid="web-view-hidden">
        The page of this tab is hidden.
        <button type="button" data-testid="web-view-show" onClick={onShowWebView}>
          Show
        </button>
      </div>
    ) : null;
  const inspector = inspected ? <ValueInspector key={inspected.key} inspected={inspected} stale={inspected.runId !== null && inspected.runId !== state.latestRunId} expand={expand} onClose={closeInspector} /> : null;
  if (outputMode === 'inline') {
    const droppedUnattributed = state.dropped.find((item) => item.line === null)?.count;
    const footer = (
      <div className="output-footer" data-testid="output-footer">
        <BeamPreparing text={beamWaiting} />
        {pill}
        <LinelessOutput unattributed={entries.unattributed} error={state.error} droppedUnattributed={droppedUnattributed} stale={state.stale} />
        {inspector}
        {hiddenWebView}
      </div>
    );
    return (
      <ValueNotationContext.Provider value={notation}>
        <InspectEntryContext.Provider value={inspect}>
          <InspectErrorContext.Provider value={inspectError}>
            <EntryMenuProvider>
              {editorFooterSlot ? createPortal(footer, editorFooterSlot) : null}
              {showsWebView ? (
                <section className="pane pane-output" aria-label="Web view" data-testid="web-view-pane">
                  {webViewSlot(true)}
                </section>
              ) : null}
            </EntryMenuProvider>
          </InspectErrorContext.Provider>
        </InspectEntryContext.Provider>
      </ValueNotationContext.Provider>
    );
  }
  return (
    <ValueNotationContext.Provider value={notation}>
      <InspectEntryContext.Provider value={inspect}>
        <InspectErrorContext.Provider value={inspectError}>
          <EntryMenuProvider>
            <section className="pane pane-output" aria-label="Output" data-testid="output-pane" data-run-status={state.status}>
              <BeamPreparing text={beamWaiting} />
              <div className="output-area">
                {pill}
                {outputOrder === 'chronological' ? (
                  <ChronologicalOutput
                    editor={editor}
                    entries={chronological}
                    error={state.error}
                    dropped={state.dropped}
                    stale={state.stale}
                    lineActions={lineActions}
                    wrap={settings.wordWrap}
                    foldLong={settings.foldLongValues}
                  />
                ) : (
                  <OutputPane
                    editor={editor}
                    entries={entries}
                    stale={state.stale}
                    error={state.error}
                    dropped={state.dropped}
                    lineActions={lineActions}
                    wrap={settings.wordWrap}
                    running={state.status === 'running'}
                  />
                )}
                {inspector}
              </div>
              {hiddenWebView}
              {showsWebView ? (
                <>
                  <WebViewSplitter
                    share={webViewShare}
                    onPreview={setWebViewPreview}
                    onCommit={(share) => {
                      setWebViewPreview(null);
                      onWebViewShareChange(share);
                    }}
                  />
                  {webViewSlot(false)}
                </>
              ) : null}
            </section>
          </EntryMenuProvider>
        </InspectErrorContext.Provider>
      </InspectEntryContext.Provider>
    </ValueNotationContext.Provider>
  );
}
