import { Download, FilePlus2, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';

import { MAX_SNIPPET_DESCRIPTION_LENGTH, MAX_SNIPPET_NAME_LENGTH } from '../../../shared/snippets.ts';
import type { Snippet, SnippetsExportResult, SnippetsImportResult, SnippetsResult } from '../../../shared/snippets.ts';

const ICON_SIZE = 14;

/** The selected code a new snippet is made of. */
export interface NewSnippet {
  body: string;
  language: string;
}

interface SnippetsPanelProps {
  snippets: readonly Snippet[];
  /** The code of the snippet being made, or null when no form is open. */
  newSnippet: NewSnippet | null;
  /** Null when the editor has no selection. */
  onStartNew: (() => void) | null;
  onCancelNew: () => void;
  onInsert: (snippet: Snippet) => void;
  onOpenInTab: (snippet: Snippet) => void;
}

const errorOf = (result: SnippetsResult): string | null => (result.ok ? null : result.error);

const snippetCount = (count: number): string => `${count} snippet${count === 1 ? '' : 's'}`;

interface Status {
  text: string;
  error: boolean;
}

function exportStatus(result: SnippetsExportResult): Status {
  return result.ok ? { text: `Exported ${snippetCount(result.count)} to ${result.file}.`, error: false } : { text: result.error, error: true };
}

function importStatus(result: SnippetsImportResult): Status {
  if (!result.ok) return { text: result.error, error: true };
  const parts = [`Imported ${snippetCount(result.imported)}.`];
  if (result.replaced > 0) parts.push(`Replaced ${result.replaced}.`);
  if (result.skipped > 0) parts.push(`Skipped ${result.skipped}: here already, or kept as they were.`);
  return { text: parts.join(' '), error: false };
}

function matches(snippet: Snippet, needle: string): boolean {
  return !needle || snippet.name.toLowerCase().includes(needle) || snippet.description.toLowerCase().includes(needle) || snippet.body.toLowerCase().includes(needle);
}

interface SnippetFormProps {
  initialName: string;
  initialDescription: string;
  submitLabel: string;
  onSubmit: (name: string, description: string) => Promise<string | null>;
  onCancel: () => void;
}

/** Name and description of a new snippet or of one being renamed; the error is main's answer. */
function SnippetForm({ initialName, initialDescription, submitLabel, onSubmit, onCancel }: SnippetFormProps) {
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    onSubmit(trimmed, description.trim()).then(
      (refusal) => {
        setBusy(false);
        setError(refusal);
      },
      (failure: unknown) => {
        setBusy(false);
        setError(failure instanceof Error ? failure.message : String(failure));
      },
    );
  };
  return (
    <form className="snippet-form" data-testid="snippet-form" onSubmit={submit} onKeyDown={(event) => event.key === 'Escape' && onCancel()}>
      <input
        className="panel-search"
        placeholder="Name"
        aria-label="Snippet name"
        value={name}
        maxLength={MAX_SNIPPET_NAME_LENGTH}
        autoFocus
        data-testid="snippet-name"
        onChange={(event) => setName(event.target.value)}
      />
      <input
        className="panel-search"
        placeholder="Description (optional)"
        aria-label="Snippet description"
        value={description}
        maxLength={MAX_SNIPPET_DESCRIPTION_LENGTH}
        data-testid="snippet-description"
        onChange={(event) => setDescription(event.target.value)}
      />
      {error ? (
        <p className="panel-error" role="alert" data-testid="snippet-error">
          {error}
        </p>
      ) : null}
      <div className="snippet-form-actions">
        <button type="submit" className="panel-text-button" disabled={!trimmed || busy} data-testid="snippet-save">
          {submitLabel}
        </button>
        <button type="button" className="panel-text-button" data-testid="snippet-cancel" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// The snippets folder at a glance: a click puts a snippet at
// the cursor; it can also open in a new tab, be renamed or deleted. New ones
// are made from the code selected in the editor.
export function SnippetsPanel({ snippets, newSnippet, onStartNew, onCancelNew, onInsert, onOpenInTab }: SnippetsPanelProps) {
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const shown = useMemo(() => snippets.filter((snippet) => matches(snippet, query.trim().toLowerCase())), [snippets, query]);

  const create = async (name: string, description: string): Promise<string | null> => {
    if (!newSnippet) return null;
    const refusal = errorOf(await window.iskorka.createSnippet({ name, description, ...newSnippet }));
    if (!refusal) onCancelNew();
    return refusal;
  };
  const rename = async (snippet: Snippet, name: string, description: string): Promise<string | null> => {
    const refusal = errorOf(await window.iskorka.updateSnippet(snippet.id, name, description));
    if (!refusal) setRenaming(null);
    return refusal;
  };
  const remove = (snippet: Snippet) => {
    window.iskorka.deleteSnippet(snippet.id, snippet.name).catch((error: unknown) => console.error('cannot delete the snippet', error));
  };
  // Export and import: main asks for the file; the outcome shows under the buttons.
  const [status, setStatus] = useState<Status | null>(null);
  const report = <T,>(transfer: Promise<T | null>, describe: (result: T) => Status) => {
    transfer.then(
      (result) => {
        if (result) setStatus(describe(result));
      },
      (error: unknown) => setStatus({ text: error instanceof Error ? error.message : String(error), error: true }),
    );
  };

  return (
    <div className="snippets-panel">
      <input className="panel-search" type="search" placeholder="Search snippets" value={query} data-testid="snippets-search" onChange={(event) => setQuery(event.target.value)} />
      {newSnippet ? (
        <SnippetForm initialName="" initialDescription="" submitLabel="Save Snippet" onSubmit={create} onCancel={onCancelNew} />
      ) : (
        <button
          type="button"
          className="panel-text-button snippet-new"
          disabled={!onStartNew}
          title={onStartNew ? 'Make a snippet of the selected code' : 'Select code in the editor first'}
          data-testid="snippet-new"
          // Keeps the editor's focus and selection.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onStartNew?.()}
        >
          <Plus size={ICON_SIZE} /> New Snippet from Selection
        </button>
      )}
      <ul className="panel-list" aria-label="Snippets">
        {shown.map((snippet) =>
          renaming === snippet.id ? (
            <li key={snippet.id} className="panel-item" data-testid="snippet-item" data-id={snippet.id}>
              <SnippetForm
                initialName={snippet.name}
                initialDescription={snippet.description}
                submitLabel="Rename"
                onSubmit={(name, description) => rename(snippet, name, description)}
                onCancel={() => setRenaming(null)}
              />
            </li>
          ) : (
            <li key={snippet.id} className="panel-item" data-testid="snippet-item" data-id={snippet.id}>
              <div className="snippet-row">
                <button
                  type="button"
                  className="panel-item-title snippet-name"
                  title="Insert at the cursor"
                  data-testid="snippet-insert"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onInsert(snippet)}
                >
                  {snippet.name}
                </button>
                <button type="button" className="panel-icon-button" aria-label="Open in a new tab" title="Open in a new tab" data-testid="snippet-open-tab" onClick={() => onOpenInTab(snippet)}>
                  <FilePlus2 size={ICON_SIZE} />
                </button>
                <button type="button" className="panel-icon-button" aria-label="Rename" title="Rename" data-testid="snippet-rename" onClick={() => setRenaming(snippet.id)}>
                  <Pencil size={ICON_SIZE} />
                </button>
                <button type="button" className="panel-icon-button" aria-label="Delete" title="Delete" data-testid="snippet-delete" onClick={() => remove(snippet)}>
                  <Trash2 size={ICON_SIZE} />
                </button>
              </div>
              {snippet.description ? <span className="snippet-description">{snippet.description}</span> : null}
            </li>
          ),
        )}
      </ul>
      {snippets.length === 0 ? (
        <p className="panel-note">No snippets yet. Select code in the editor, then make a snippet of it here or from the editor's context menu.</p>
      ) : shown.length === 0 ? (
        <p className="panel-note">Nothing matches.</p>
      ) : null}
      <div className="snippets-transfer">
        <button type="button" className="panel-text-button" title="Add snippets from an exported file" data-testid="snippets-import" onClick={() => report(window.iskorka.importSnippets(), importStatus)}>
          <Download size={ICON_SIZE} /> Import…
        </button>
        <button
          type="button"
          className="panel-text-button"
          title="Save every snippet into one file"
          disabled={snippets.length === 0}
          data-testid="snippets-export"
          onClick={() => report(window.iskorka.exportSnippets(), exportStatus)}
        >
          <Upload size={ICON_SIZE} /> Export…
        </button>
      </div>
      {status ? (
        <p className={status.error ? 'panel-error' : 'panel-note'} role="status" data-testid="snippets-status">
          {status.text}
        </p>
      ) : null}
    </div>
  );
}
