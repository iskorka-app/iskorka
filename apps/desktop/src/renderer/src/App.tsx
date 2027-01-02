import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';

import type { AppInfo, MenuCommand } from '../../shared/ipc.ts';
import { GO_TO_DRAFT_COMMANDS, chordOf, displayChord, isGoToDraftCommand } from '../../shared/keybindings.ts';
import { draftTitle, environmentOf, environmentsFor, fileNameOf, folderOf, isGleamEnvironment, languageOf, neighbourDraftId, outputOrderOf, runsInPage, suggestedFileName } from '../../shared/drafts.ts';
import type { DraftsState, StoredDraft } from '../../shared/drafts.ts';
import { DEFAULT_OUTPUT_SHARE, DEFAULT_SETTINGS } from '../../shared/settings.ts';
import { snippetLanguageOf } from '../../shared/snippets.ts';
import { DraftSession } from './drafts/DraftSession.tsx';
import type { DraftSessionControls } from './drafts/DraftSession.tsx';
import { TabBar } from './drafts/TabBar.tsx';
import { useDrafts } from './drafts/use-drafts.ts';
import { DraftsPanel } from './drafts/DraftsPanel.tsx';
import { EnvironmentPicker } from './drafts/EnvironmentPicker.tsx';
import { OutputOrderButton } from './drafts/OutputOrderButton.tsx';
import { FileChangedBanner } from './drafts/FileChangedBanner.tsx';
import { useRecentFiles } from './drafts/use-recent-files.ts';
import { CODE_FONT_FAMILIES, fontFeatures } from './editor/code-font.ts';
import { CodeEditor } from './editor/CodeEditor.tsx';
import type { CodeEditorControls } from './editor/CodeEditor.tsx';
import { PackageSourceViewer } from './editor/PackageSourceViewer.tsx';
import { usePackageSource } from './editor/use-package-source.ts';
import { FormatNotice } from './editor/FormatNotice.tsx';
import { formatWithPrettier, prettierOptionsOf } from './editor/prettier.ts';
import type { FormatResult } from './editor/prettier.ts';
import { registerGleamEditor } from './editor/gleam-editor.ts';
import { insertSnippet, registerSnippetCompletions } from './editor/snippets.ts';
import { applyEditorKeybindings } from './editor/keybindings.ts';
import type { monaco } from './editor/monaco.ts';
import { GleamPackagesPanel } from './packages/GleamPackagesPanel.tsx';
import { PackagesPanel } from './packages/PackagesPanel.tsx';
import { useGleamPackages } from './packages/use-gleam-packages.ts';
import { usePackages } from './packages/use-packages.ts';
import type { RunnerState } from './engine/use-runner.ts';
import { ActivityBar } from './layout/ActivityBar.tsx';
import type { SidePanelId } from './layout/ActivityBar.tsx';
import { SidePanel } from './layout/SidePanel.tsx';
import { EnvironmentSection } from './settings/EnvironmentSection.tsx';
import { SettingsDialog } from './settings/SettingsDialog.tsx';
import type { SettingsRequest } from './settings/SettingsDialog.tsx';
import { SnippetsPanel } from './snippets/SnippetsPanel.tsx';
import type { NewSnippet } from './snippets/SnippetsPanel.tsx';
import { useSnippets } from './snippets/use-snippets.ts';
import { useSettings } from './settings/use-settings.ts';
import { PaneSplitter } from './layout/PaneSplitter.tsx';
import { useTheme } from './theme/use-theme.ts';
import { UpdateNotice } from './updates/UpdateNotice.tsx';
import { MainErrorNotice } from './main-errors/MainErrorNotice.tsx';

const NO_LOGPOINTS: readonly number[] = [];
/** Commands that change the code where the user looks: not while a package's source covers it. */
const COMMANDS_ON_SHOWN_CODE: ReadonlySet<MenuCommand> = new Set(['toggle-logpoint', 'clear-logpoints', 'format-document']);

export function App() {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [editorFooterSlot, setEditorFooterSlot] = useState<HTMLElement | null>(null);
  // A count rather than a flag: Esc and Cmd+, in a row would otherwise batch
  // into "still open" and the dialog would not reopen.
  const [settingsRequest, setSettingsRequest] = useState<SettingsRequest>({ count: 0, section: null });
  const { settings, update: updateSettings } = useSettings();
  const shown = settings ?? DEFAULT_SETTINGS;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const drafts = useDrafts(shown.newDraftEnvironment);
  useTheme(shown);
  const [fullScreen, setFullScreen] = useState(false);
  useEffect(() => window.iskorka.onFullScreenChange(setFullScreen), []);
  // While the splitter is dragged the pane follows it; the share is saved on release.
  const [previewShare, setPreviewShare] = useState<number | null>(null);
  const outputShare = previewShare ?? settings?.outputShare ?? DEFAULT_OUTPUT_SHARE;
  const sessionsRef = useRef(new Map<string, DraftSessionControls>());
  const editorControlsRef = useRef<CodeEditorControls>(null);
  const {
    state,
    current,
    create,
    createWith,
    close,
    reopen,
    reopenDraft,
    activate,
    rename,
    updateCode,
    setLogpoints,
    setWorkingDirectory,
    setEnvironment,
    toggleOutputOrder,
    openFiles,
    markSaved,
    isUnsaved,
    markLoaded,
    detachFile,
  } = drafts;
  const activeId = state?.activeId ?? null;
  const activeDraft = state?.open.find((draft) => draft.id === activeId);
  const activeRunsInPage = activeDraft ? runsInPage(environmentOf(activeDraft)) : false;
  // A Browser draft's page lives in the output pane, so the pane stays even in inline mode.
  const showsOutputPane = shown.outputMode !== 'inline' || (activeRunsInPage && shown.showWebView);
  // The shown tab's order; null until the settings are loaded, and without an output
  // pane to order (inline mode: a Browser draft's pane then holds only the page).
  const activeOutputOrder = activeDraft && settings && settings.outputMode !== 'inline' ? outputOrderOf(activeDraft, shown.outputOrder) : null;
  useEffect(() => window.iskorka.setMenuOutputOrder(activeOutputOrder), [activeOutputOrder]);
  const toggleActiveOutputOrder = useCallback(() => {
    if (activeId && activeOutputOrder !== null) toggleOutputOrder(activeId, shown.outputOrder);
  }, [activeId, activeOutputOrder, shown.outputOrder, toggleOutputOrder]);
  // The page of a Browser draft is drawn over the window: a dialog, the environment list or a dragged splitter needs it away.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [environmentListOpen, setEnvironmentListOpen] = useState(false);
  const webViewHidden = settingsOpen || environmentListOpen || previewShare !== null;
  const [panel, setPanel] = useState<SidePanelId | null>(null);
  // A Gleam tab's packages come from Hex; every other tab's from npm.
  const gleamTab = activeDraft ? isGleamEnvironment(environmentOf(activeDraft)) : false;
  const packages = usePackages(panel === 'packages' && !gleamTab);
  const gleamPackages = useGleamPackages(panel === 'packages' && gleamTab);
  const [runStatuses, setRunStatuses] = useState<Record<string, RunnerState['status']>>({});
  const reportRunStatus = useCallback(
    (draftId: string, status: RunnerState['status']) =>
      setRunStatuses((current) => (current[draftId] === status ? current : { ...current, [draftId]: status })),
    [],
  );
  const activeSession = (): DraftSessionControls | undefined => (activeId ? sessionsRef.current.get(activeId) : undefined);
  const openSettings = useCallback(() => setSettingsRequest(({ count }) => ({ count: count + 1, section: null })), []);
  const openAbout = useCallback(() => setSettingsRequest(({ count }) => ({ count: count + 1, section: 'about' })), []);
  const recentFiles = useRecentFiles();
  const changeWebViewShare = useCallback((share: number) => updateSettings({ webViewShare: share }), [updateSettings]);
  const showWebView = useCallback(() => updateSettings({ showWebView: true }), [updateSettings]);

  // Snippets: in the completion list, and made of the
  // selection from the panel or the editor's context menu.
  const snippets = useSnippets();
  const snippetsRef = useRef(snippets);
  snippetsRef.current = snippets;
  useEffect(() => {
    const completions = registerSnippetCompletions(() => snippetsRef.current);
    return () => completions.dispose();
  }, []);
  // Names, types and docs in Gleam tabs; a tab's target says which modules it can use.
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  useEffect(() => {
    const gleamEditor = registerGleamEditor((draftId) => {
      const draft = draftsRef.current.current()?.open.find(({ id }) => id === draftId);
      return draft ? environmentOf(draft) : null;
    });
    return () => gleamEditor.dispose();
  }, []);
  // The source of a package, over the code of the tab it was opened from.
  const packageSource = usePackageSource(editor, activeId);
  const [newSnippet, setNewSnippet] = useState<NewSnippet | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const startNewSnippet = useCallback(() => {
    const model = editor?.getModel();
    const selection = editor?.getSelection();
    if (!model || !selection || selection.isEmpty()) return;
    const id = model.getLanguageId();
    const language = id === 'javascript' || id === 'elixir' ? id : 'typescript';
    setNewSnippet({ body: model.getValueInRange(selection), language: snippetLanguageOf(language) });
    setPanel('snippets');
  }, [editor]);
  useEffect(() => {
    if (!editor) return undefined;
    const action = editor.addAction({
      id: 'iskorka.saveSelectionAsSnippet',
      label: 'Save Selection as Snippet…',
      precondition: 'editorHasSelection',
      contextMenuGroupId: '9_cutcopypaste',
      contextMenuOrder: 10,
      run: startNewSnippet,
    });
    return () => action.dispose();
  }, [editor, startNewSnippet]);
  // The panel's button needs to know whether there is a selection to make a snippet of.
  useEffect(() => {
    if (!editor || panel !== 'snippets') return undefined;
    const update = () => setHasSelection(!(editor.getSelection()?.isEmpty() ?? true));
    update();
    const subscription = editor.onDidChangeCursorSelection(update);
    return () => subscription.dispose();
  }, [editor, panel]);

  useEffect(() => {
    window.iskorka.getAppInfo().then(setAppInfo, (error: unknown) => {
      console.error('cannot read app info', error);
    });
  }, []);

  const sessionRef = useCallback(
    (draftId: string) => (controls: DraftSessionControls | null) => {
      if (controls) sessionsRef.current.set(draftId, controls);
      else sessionsRef.current.delete(draftId);
    },
    [],
  );

  const chooseFolderFor = useCallback(
    (draftId: string) => {
      window.iskorka.chooseFolder().then(
        (folder) => {
          if (folder) setWorkingDirectory(draftId, folder);
        },
        (error: unknown) => console.error('cannot choose a folder', error),
      );
    },
    [setWorkingDirectory],
  );

  // File tabs: Open, Save, Save As. Main shows the dialogs and reports a failed write itself.
  const openFromDisk = useCallback(() => {
    window.iskorka.openFiles().then(openFiles, (error: unknown) => console.error('cannot open files', error));
  }, [openFiles]);
  /** True once the code is in the file; false when the user cancelled Save As or the write failed (main told them). */
  const saveDraft = useCallback(
    async (draft: StoredDraft, asNewFile: boolean): Promise<boolean> => {
      try {
        // Format on save writes the code as Prettier left it; code it cannot format is saved as it is.
        const code = (settingsRef.current?.formatOnSave ? await editorControlsRef.current?.format(draft.id) : null) ?? draft.code;
        const result =
          draft.file && !asNewFile ? await window.iskorka.saveFile(draft.file, code) : await window.iskorka.saveFileAs(draft.file ?? suggestedFileName(draft), code);
        if (!result.ok) return false;
        markSaved(draft.id, result.path, code);
        // A draft saved as a file runs in the file's folder now; what its code wrote may move along.
        if (!draft.file && !draft.workingDirectory) {
          void window.iskorka.offerDraftFolderMove(draft.id, folderOf(result.path)).catch((error: unknown) => console.error('cannot move the draft folder', error));
        }
        return true;
      } catch (error) {
        console.error('cannot save', error);
        return false;
      }
    },
    [markSaved],
  );

  // Gleam code goes to gleam format, JS to Prettier: with the code's own
  // config file if it has one, else the Formatting settings. Why code was not
  // formatted shows above the editor until the next edit or format of that draft.
  const [formatNotice, setFormatNotice] = useState<{ draftId: string; text: string; detail?: string } | null>(null);
  const formatCode = useCallback(
    async (draftId: string, code: string): Promise<string | null> => {
      const draft = current()?.open.find((candidate) => candidate.id === draftId);
      const appSettings = settingsRef.current;
      const language = draft ? languageOf(draft) : null;
      // Elixir has no formatter here: its code stays as it is, quietly.
      if (!draft || !appSettings || language === null || language === 'elixir') return null;
      const settle = (result: FormatResult): string | null => {
        setFormatNotice(result.ok ? (notice) => (notice?.draftId === draftId ? null : notice) : { draftId, text: `Not formatted: ${result.error}` });
        return result.ok ? result.code : null;
      };
      try {
        if (language === 'gleam') return settle(await window.iskorka.formatGleam(code));
        const folder = draft.file ? folderOf(draft.file) : (draft.workingDirectory ?? null);
        const config = await window.iskorka.prettierConfig(draft.id, folder, draft.file ? fileNameOf(draft.file) : suggestedFileName(draft));
        if (config.kind === 'unreadable') {
          setFormatNotice({ draftId, text: `Not formatted: ${config.reason}`, detail: config.file });
          return null;
        }
        return settle(await formatWithPrettier(code, language, config.kind === 'file' ? config.options : prettierOptionsOf(appSettings)));
      } catch (error) {
        console.error('cannot format', error);
        return null;
      }
    },
    [current],
  );
  const changeCode = useCallback(
    (draftId: string, code: string) => {
      updateCode(draftId, code);
      setFormatNotice((notice) => (notice?.draftId === draftId ? null : notice));
    },
    [updateCode],
  );

  // Unsaved file tabs: each is shown and settled with the user
  // in turn; Cancel, a cancelled Save As or a failed write stops there.
  const isUnsavedRef = useRef(isUnsaved);
  isUnsavedRef.current = isUnsaved;
  const settleUnsaved = useCallback(
    async (ids: readonly string[]): Promise<boolean> => {
      for (const id of ids) {
        const draft = current()?.open.find((candidate) => candidate.id === id);
        if (!draft || !isUnsavedRef.current(draft)) continue;
        activate(id);
        const choice = await window.iskorka.confirmUnsaved(draftTitle(draft));
        if (choice === 'cancel') return false;
        if (choice === 'save' && !(await saveDraft(draft, false))) return false;
      }
      return true;
    },
    [activate, current, saveDraft],
  );
  // Restart to update quits the app: unsaved file tabs are settled first, as on a quit,
  // since the installer starts before the window closes and a Cancel then could not stop it.
  const restartToUpdate = useCallback(() => {
    const unsaved = (current()?.open ?? []).filter((draft) => isUnsavedRef.current(draft)).map((draft) => draft.id);
    settleUnsaved(unsaved).then(
      (settled) => {
        if (settled) window.iskorka.restartToUpdate();
      },
      (error: unknown) => console.error('cannot settle unsaved tabs', error),
    );
  }, [current, settleUnsaved]);
  const closeTab = useCallback(
    (id: string) => {
      void settleUnsaved([id]).then((settled) => {
        if (settled) close(id);
      });
    },
    [close, settleUnsaved],
  );
  // Changes made outside the app. A tab without unsaved edits
  // takes the file's new code at once; one with edits asks which stays.
  const [diskConflicts, setDiskConflicts] = useState<Readonly<Record<string, string>>>({});
  const watchedFiles = (state?.open ?? []).flatMap((draft) => (draft.file ? [draft.file] : []));
  const watchedKey = watchedFiles.join('\n');
  useEffect(() => {
    window.iskorka.watchFiles(watchedKey ? watchedKey.split('\n') : []);
  }, [watchedKey]);
  const loadFromDisk = useCallback(
    (id: string, code: string) => {
      markLoaded(id, code);
      editorControlsRef.current?.replaceCode(id, code);
      setDiskConflicts(({ [id]: _settled, ...rest }) => rest);
    },
    [markLoaded],
  );
  useEffect(() => window.iskorka.onFilesOpened(openFiles), [openFiles]);
  const openRecent = useCallback(
    (file: string) => {
      window.iskorka.openRecentFile(file).then(
        (opened) => {
          if (opened) openFiles([opened]);
        },
        (error: unknown) => console.error('cannot open a recent file', error),
      );
    },
    [openFiles],
  );
  useEffect(() => {
    const offChanged = window.iskorka.onFileChanged((file, code) => {
      const tab = current()?.open.find((draft) => draft.file === file);
      if (!tab) return;
      if (isUnsavedRef.current(tab)) setDiskConflicts((conflicts) => ({ ...conflicts, [tab.id]: code }));
      else loadFromDisk(tab.id, code);
    });
    const offRemoved = window.iskorka.onFileRemoved((file) => {
      const tab = current()?.open.find((draft) => draft.file === file);
      if (!tab) return;
      detachFile(tab.id);
      setDiskConflicts(({ [tab.id]: _gone, ...rest }) => rest);
    });
    return () => {
      offChanged();
      offRemoved();
    };
  }, [current, detachFile, loadFromDisk]);
  const activeConflict = activeId ? diskConflicts[activeId] : undefined;

  useEffect(
    () =>
      window.iskorka.onBeforeClose(() => {
        const unsaved = (current()?.open ?? []).filter((draft) => isUnsavedRef.current(draft)).map((draft) => draft.id);
        void settleUnsaved(unsaved).then(window.iskorka.answerClose, (error: unknown) => {
          console.error('cannot settle unsaved tabs', error);
          window.iskorka.answerClose(false);
        });
      }),
    [current, settleUnsaved],
  );

  // Read from the latest state: a held key can press again before React renders the last switch.
  const goToDraft = useCallback(
    (find: (state: DraftsState) => string | null | undefined) => {
      const latest = current();
      const id = latest ? find(latest) : null;
      if (id && id !== latest?.activeId) activate(id);
    },
    [activate, current],
  );

  // One place runs the commands, whether the menu sent one or the editor
  // caught its chord (editor/keybindings.ts).
  const codeIsCovered = packageSource.step !== null;
  const runCommand = useCallback(
    (command: MenuCommand) => {
      if (codeIsCovered && COMMANDS_ON_SHOWN_CODE.has(command)) return;
      const active = activeId ? sessionsRef.current.get(activeId) : undefined;
      if (command === 'run') active?.runNow();
      else if (command === 'stop') active?.stop();
      else if (command === 'new-draft') create();
      else if (command === 'reopen-draft') reopen();
      else if (command === 'next-draft') goToDraft((open) => neighbourDraftId(open, 1));
      else if (command === 'previous-draft') goToDraft((open) => neighbourDraftId(open, -1));
      else if (command === 'go-to-last-draft') goToDraft(({ open }) => open.at(-1)?.id);
      else if (isGoToDraftCommand(command)) goToDraft(({ open }) => open[GO_TO_DRAFT_COMMANDS.indexOf(command)]?.id);
      else if (command === 'open-settings') openSettings();
      else if (command === 'open-about') openAbout();
      else if (command === 'toggle-logpoint') editorControlsRef.current?.toggleLogpointAtCursor();
      else if (command === 'clear-logpoints') editorControlsRef.current?.clearLogpoints();
      else if (command === 'choose-working-folder' && activeId) chooseFolderFor(activeId);
      else if (command === 'reset-working-folder' && activeId) setWorkingDirectory(activeId, null);
      else if (command === 'close-draft' && activeId) closeTab(activeId);
      else if (command === 'open-file') openFromDisk();
      else if (command === 'format-document' && activeId) void editorControlsRef.current?.format(activeId);
      else if (command === 'toggle-word-wrap') updateSettings({ wordWrap: !shown.wordWrap });
      else if (command === 'toggle-output-order') toggleActiveOutputOrder();
      else if (command === 'save' || command === 'save-as') {
        const latest = current();
        const shown = latest?.open.find((draft) => draft.id === latest.activeId);
        if (shown) void saveDraft(shown, command === 'save-as');
      }
    },
    [activeId, chooseFolderFor, closeTab, codeIsCovered, create, current, goToDraft, openAbout, openFromDisk, openSettings, reopen, saveDraft, setWorkingDirectory, shown.wordWrap, toggleActiveOutputOrder, updateSettings],
  );
  const runCommandRef = useRef(runCommand);
  runCommandRef.current = runCommand;
  useEffect(() => window.iskorka.onMenuCommand((command) => runCommandRef.current(command)), []);
  const keybindings = shown.keybindings;
  useEffect(() => {
    const editorKeys = applyEditorKeybindings(keybindings, (command) => runCommandRef.current(command));
    return () => editorKeys.dispose();
  }, [keybindings]);
  const platform = window.iskorka.platform;
  const shortcutLabel = (command: MenuCommand): string => displayChord(chordOf(command, keybindings, platform), platform);

  return (
    <div
      className="app"
      data-platform={window.iskorka.platform}
      data-full-screen={fullScreen}
      data-output-highlight={shown.outputHighlight}
      data-stale-dim={shown.dimStaleOutput}
      data-stale-hatch={shown.hatchStaleOutput}
      // The output and the inspector follow the editor's font settings.
      style={
        {
          '--code-font': CODE_FONT_FAMILIES[shown.codeFont],
          '--code-font-size': `${shown.fontSize}px`,
          '--code-font-features': fontFeatures(shown.fontLigatures),
        } as CSSProperties
      }
    >
      <header className="title-bar">
        {state ? (
          <TabBar
            drafts={state.open}
            activeId={activeId}
            runStatuses={runStatuses}
            isUnsaved={isUnsaved}
            onActivate={activate}
            onClose={closeTab}
            onCreate={create}
            onRename={rename}
          />
        ) : null}
        {activeOutputOrder === null ? null : (
          <OutputOrderButton order={activeOutputOrder} shortcut={shortcutLabel('toggle-output-order')} onToggle={toggleActiveOutputOrder} />
        )}
        {activeDraft ? (
          <EnvironmentPicker
            environment={environmentOf(activeDraft)}
            environments={environmentsFor(activeDraft)}
            onChange={(environment) => setEnvironment(activeDraft.id, environment)}
            onOpenChange={setEnvironmentListOpen}
          />
        ) : null}
      </header>
      <div className="workspace">
        <ActivityBar
          runStatus={(activeId ? runStatuses[activeId] : undefined) ?? 'idle'}
          onRun={() => activeSession()?.runNow()}
          onStop={() => activeSession()?.stop()}
          panel={panel}
          onTogglePanel={(id) => setPanel((current) => (current === id ? null : id))}
          {...(activeRunsInPage ? { webView: shown.showWebView } : {})}
          onToggleWebView={() => updateSettings({ showWebView: !shown.showWebView })}
          {...(window.iskorka.platform === 'darwin' ? {} : { onOpenMenu: (x: number, y: number) => window.iskorka.openAppMenu(x, y) })}
          onOpenSettings={openSettings}
          shortcuts={{ run: shortcutLabel('run'), stop: shortcutLabel('stop'), settings: shortcutLabel('open-settings') }}
        />
        {panel === 'drafts' && state ? (
          <SidePanel title="Drafts" testId="drafts-panel" onClose={() => setPanel(null)}>
            <DraftsPanel
              state={state}
              runStatuses={runStatuses}
              onActivate={activate}
              onReopen={reopenDraft}
              onChooseFolder={chooseFolderFor}
              onResetFolder={(id) => setWorkingDirectory(id, null)}
              recentFiles={recentFiles}
              onOpenRecent={openRecent}
            />
          </SidePanel>
        ) : null}
        {panel === 'snippets' ? (
          <SidePanel title="Snippets" testId="snippets-panel" onClose={() => setPanel(null)}>
            <SnippetsPanel
              snippets={snippets}
              newSnippet={newSnippet}
              onStartNew={hasSelection ? startNewSnippet : null}
              onCancelNew={() => setNewSnippet(null)}
              onInsert={(snippet) => {
                if (editor) insertSnippet(editor, snippet.body);
              }}
              onOpenInTab={(snippet) => createWith(snippet.body, snippet.name)}
            />
          </SidePanel>
        ) : null}
        {panel === 'packages' ? (
          <SidePanel title="Packages" testId="packages-panel" onClose={() => setPanel(null)}>
            {gleamTab ? <GleamPackagesPanel packages={gleamPackages} /> : <PackagesPanel packages={packages} />}
          </SidePanel>
        ) : null}
        {panel === 'environment' ? (
          <SidePanel title="Environment variables" testId="environment-panel" onClose={() => setPanel(null)}>
            <EnvironmentSection open />
          </SidePanel>
        ) : null}
        <main className="panes" style={{ '--output-share': outputShare } as CSSProperties}>
          <section className="pane pane-editor" aria-label="Code">
            {activeConflict !== undefined && activeDraft?.file ? (
              <FileChangedBanner
                fileName={draftTitle(activeDraft)}
                // Mine stays; the file's code is what the tab now differs from.
                onKeepMine={() => {
                  markLoaded(activeDraft.id, activeConflict);
                  setDiskConflicts(({ [activeDraft.id]: _settled, ...rest }) => rest);
                }}
                onLoadFromDisk={() => loadFromDisk(activeDraft.id, activeConflict)}
              />
            ) : null}
            {formatNotice && formatNotice.draftId === activeId ? <FormatNotice text={formatNotice.text} {...(formatNotice.detail ? { detail: formatNotice.detail } : {})} onDismiss={() => setFormatNotice(null)} /> : null}
            <div className="code-area">
              <CodeEditor
                drafts={state?.open ?? []}
                activeId={activeId}
                onChange={changeCode}
                onLogpointsChange={setLogpoints}
                onEditorReady={setEditor}
                controlsRef={editorControlsRef}
                appearance={shown}
                formatCode={formatCode}
              />
              {packageSource.step ? (
                <PackageSourceViewer step={packageSource.step} isFirst={packageSource.isFirst} appearance={shown} onEditorReady={packageSource.setViewer} onBack={packageSource.back} onClose={packageSource.close} />
              ) : null}
            </div>
            <div className="editor-footer" ref={setEditorFooterSlot} />
          </section>
          {showsOutputPane ? (
            <PaneSplitter
              share={outputShare}
              onPreview={setPreviewShare}
              onCommit={(share) => {
                setPreviewShare(null);
                updateSettings({ outputShare: share });
              }}
            />
          ) : null}
          {/* Sessions wait for the settings: the first run of a restored draft already uses them. */}
          {settings &&
            state?.open.map((draft) => (
              <DraftSession
                key={draft.id}
                draftId={draft.id}
                code={draft.code}
                logpoints={draft.logpoints ?? NO_LOGPOINTS}
                // A file tab runs in its file's folder unless the user chose another.
                workingDirectory={draft.workingDirectory ?? (draft.file ? folderOf(draft.file) : undefined)}
                environment={environmentOf(draft)}
                outputOrder={outputOrderOf(draft, settings.outputOrder)}
                active={draft.id === activeId}
                editor={editor}
                controlsRef={sessionRef(draft.id)}
                editorFooterSlot={editorFooterSlot}
                settings={settings}
                webViewHidden={webViewHidden}
                onWebViewShareChange={changeWebViewShare}
                onShowWebView={showWebView}
                onRunStatus={reportRunStatus}
              />
            ))}
        </main>
      </div>
      {appInfo ? <MainErrorNotice appName={appInfo.name} /> : null}
      {appInfo ? <UpdateNotice appName={appInfo.name} onRestart={restartToUpdate} /> : null}
      {settings ? <SettingsDialog request={settingsRequest} settings={settings} appInfo={appInfo} onChange={updateSettings} onOpenChange={setSettingsOpen} /> : null}
    </div>
  );
}
