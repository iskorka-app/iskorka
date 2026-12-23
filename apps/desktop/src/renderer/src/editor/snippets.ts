import { snippetFits } from '../../../shared/snippets.ts';
import type { Snippet } from '../../../shared/snippets.ts';
import { monaco } from './monaco.ts';

// Snippets in the editor: offered by name in the completion
// list, and put at the cursor from the Snippets panel. Either way the body is
// copied as it is: `$1` or `${x}` in it are text, not placeholders.

/** Offers the snippets `snippets()` answers at the time; the provider stays for the editor's life. */
export function registerSnippetCompletions(snippets: () => readonly Snippet[]): monaco.IDisposable {
  return monaco.languages.registerCompletionItemProvider(['typescript', 'javascript', 'elixir', 'gleam'], {
    provideCompletionItems: (model, position) => {
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      const id = model.getLanguageId();
      const language = id === 'javascript' || id === 'elixir' || id === 'gleam' ? id : 'typescript';
      const suggestions = snippets()
        .filter((snippet) => snippetFits(snippet.language, language))
        .map(
          (snippet): monaco.languages.CompletionItem => ({
            label: { label: snippet.name, description: 'snippet' },
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail: snippet.description || snippet.name,
            documentation: { value: `\`\`\`${snippet.language}\n${snippet.body}\n\`\`\`` },
            // Plain text: Monaco escapes it, then indents its lines like the line it lands on.
            insertText: snippet.body,
            filterText: snippet.name,
            range,
          }),
        );
      return { suggestions };
    },
  });
}

/** Replaces the selection with a body, its lines indented like the line it starts on; one Undo takes it out. */
export function insertSnippet(editor: monaco.editor.ICodeEditor, body: string): void {
  const model = editor.getModel();
  const selection = editor.getSelection();
  if (!model || !selection) return;
  const indent = /^\s*/.exec(model.getLineContent(selection.startLineNumber))?.[0] ?? '';
  const text = body
    .split('\n')
    .map((line, index) => (index === 0 || line === '' ? line : `${indent}${line}`))
    .join('\n');
  editor.pushUndoStop();
  editor.executeEdits('snippet', [{ range: selection, text, forceMoveMarkers: true }]);
  editor.pushUndoStop();
  editor.focus();
}
