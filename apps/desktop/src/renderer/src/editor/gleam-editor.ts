import type { Environment } from '../../../shared/drafts.ts';
import { gleamTargetOf } from '../../../shared/gleam-editor.ts';
import type { EditorCompletion, EditorRange, GleamEditorRequest } from '../../../shared/gleam-editor.ts';
import { draftIdOfModel } from './CodeEditor.tsx';
import { monaco } from './monaco.ts';

// What the editor knows of a Gleam tab's code, from the language server main
// runs (engine-gleam, editor-service.ts). It counts lines and characters from
// 0, Monaco from 1.

const { CompletionItemKind } = monaco.languages;

/** The protocol's CompletionItemKind, as far as gleam uses it, in Monaco's. */
const KINDS: Readonly<Record<number, monaco.languages.CompletionItemKind>> = {
  2: CompletionItemKind.Method,
  3: CompletionItemKind.Function,
  4: CompletionItemKind.Constructor,
  5: CompletionItemKind.Field,
  6: CompletionItemKind.Variable,
  7: CompletionItemKind.Class,
  9: CompletionItemKind.Module,
  13: CompletionItemKind.Enum,
  14: CompletionItemKind.Keyword,
  20: CompletionItemKind.EnumMember,
  21: CompletionItemKind.Constant,
};

const NAME_TRIGGER = '.';
/** What asks for names in an import only: elsewhere they are a space, a division and a block. */
const IMPORT_TRIGGERS = [' ', '/', '{'];
const IMPORT_LINE = /^import\s/;

const rangeOf = ({ start, end }: EditorRange): monaco.IRange => ({
  startLineNumber: start.line + 1,
  startColumn: start.character + 1,
  endLineNumber: end.line + 1,
  endColumn: end.character + 1,
});

const itemOf = (completion: EditorCompletion, word: monaco.IRange): monaco.languages.CompletionItem => ({
  label: { label: completion.label, ...(completion.module === undefined ? {} : { description: completion.module }) },
  kind: KINDS[completion.kind] ?? CompletionItemKind.Text,
  insertText: completion.text,
  range: completion.range ? rangeOf(completion.range) : word,
  additionalTextEdits: completion.edits.map(({ range, text }) => ({ range: rangeOf(range), text })),
  ...(completion.detail === undefined ? {} : { detail: completion.detail }),
  ...(completion.documentation === undefined ? {} : { documentation: { value: completion.documentation } }),
  ...(completion.sortText === undefined ? {} : { sortText: completion.sortText }),
});

/** Gives Gleam tabs completion; `environmentOf` says where a draft runs. */
export function registerGleamEditor(environmentOf: (draftId: string) => Environment | null): monaco.IDisposable {
  const requestAt = (model: monaco.editor.ITextModel, position: monaco.Position): GleamEditorRequest => {
    const draftId = draftIdOfModel(model);
    return { draftId, source: model.getValue(), position: { line: position.lineNumber - 1, character: position.column - 1 }, target: gleamTargetOf(environmentOf(draftId)) };
  };
  return monaco.languages.registerCompletionItemProvider('gleam', {
    triggerCharacters: [NAME_TRIGGER, ...IMPORT_TRIGGERS],
    provideCompletionItems: async (model, position, { triggerCharacter }) => {
      if (triggerCharacter !== undefined && IMPORT_TRIGGERS.includes(triggerCharacter) && !IMPORT_LINE.test(model.getLineContent(position.lineNumber))) return { suggestions: [] };
      const { startColumn, endColumn } = model.getWordUntilPosition(position);
      const word = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn, endColumn };
      const completions = await window.iskorka.completeGleam(requestAt(model, position));
      return { suggestions: completions.map((completion) => itemOf(completion, word)) };
    },
  });
}
