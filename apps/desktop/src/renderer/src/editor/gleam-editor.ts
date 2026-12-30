import type { Environment } from '../../../shared/drafts.ts';
import { gleamTargetOf } from '../../../shared/gleam-editor.ts';
import type { EditorCompletion, EditorRange, GleamEditorRequest } from '../../../shared/gleam-editor.ts';
import { draftIdOfModel } from './CodeEditor.tsx';
import { monaco } from './monaco.ts';
import { packageSourceModel, packageSourceOf } from './package-sources.ts';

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

const SIGNATURE_TRIGGERS = ['(', ',', ':'];
const NAME_TRIGGER = '.';
/** What asks for names in an import only: elsewhere they are a space, a division and a block. */
const IMPORT_TRIGGERS = [' ', '/', '{'];
const IMPORT_LINE = /^import\s/;

/** Names the code of packages in a request, where a tab has its draft's id. */
const PACKAGE_SOURCE_ID = 'package-source';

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
  // Absent, not empty: with any, Enter always takes the suggestion, even one that is typed in full already.
  ...(completion.edits.length === 0 ? {} : { additionalTextEdits: completion.edits.map(({ range, text }) => ({ range: rangeOf(range), text })) }),
  ...(completion.detail === undefined ? {} : { detail: completion.detail }),
  ...(completion.documentation === undefined ? {} : { documentation: { value: completion.documentation } }),
  ...(completion.sortText === undefined ? {} : { sortText: completion.sortText }),
});

/**
 * Gives Gleam tabs completion, types on hover, definitions and the signature
 * of the call being typed; a package's source opened from a tab has types and
 * definitions too. `environmentOf` says where a draft runs.
 */
export function registerGleamEditor(environmentOf: (draftId: string) => Environment | null): monaco.IDisposable {
  const requestAt = (model: monaco.editor.ITextModel, position: monaco.Position): GleamEditorRequest => {
    const place = { source: model.getValue(), position: { line: position.lineNumber - 1, character: position.column - 1 } };
    const packageSource = packageSourceOf(model.uri);
    if (packageSource) return { ...place, draftId: PACKAGE_SOURCE_ID, target: packageSource.target, isPackageSource: true };
    const draftId = draftIdOfModel(model);
    return { ...place, draftId, target: gleamTargetOf(environmentOf(draftId)) };
  };
  const completions = monaco.languages.registerCompletionItemProvider('gleam', {
    triggerCharacters: [NAME_TRIGGER, ...IMPORT_TRIGGERS],
    provideCompletionItems: async (model, position, { triggerCharacter }) => {
      if (triggerCharacter !== undefined && IMPORT_TRIGGERS.includes(triggerCharacter) && !IMPORT_LINE.test(model.getLineContent(position.lineNumber))) return { suggestions: [] };
      const { startColumn, endColumn } = model.getWordUntilPosition(position);
      const word = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn, endColumn };
      const completions = await window.iskorka.completeGleam(requestAt(model, position));
      return { suggestions: completions.map((completion) => itemOf(completion, word)) };
    },
  });
  const hovers = monaco.languages.registerHoverProvider('gleam', {
    provideHover: async (model, position) => {
      const hover = await window.iskorka.hoverGleam(requestAt(model, position));
      return hover && { contents: [{ value: hover.text }], ...(hover.range ? { range: rangeOf(hover.range) } : {}) };
    },
  });
  const definitions = monaco.languages.registerDefinitionProvider('gleam', {
    provideDefinition: async (model, position) => {
      const request = requestAt(model, position);
      const definition = await window.iskorka.gleamDefinition(request);
      if (!definition) return null;
      // The editor reads the model of the place it goes to, so it has to be there with the answer.
      const { uri } = definition.source ? packageSourceModel(definition.source, request.target) : model;
      return { uri, range: rangeOf(definition.range) };
    },
  });
  const signatures = monaco.languages.registerSignatureHelpProvider('gleam', {
    signatureHelpTriggerCharacters: SIGNATURE_TRIGGERS,
    provideSignatureHelp: async (model, position) => {
      const signature = await window.iskorka.gleamSignature(requestAt(model, position));
      if (!signature) return null;
      const { label, documentation, parameters, activeParameter } = signature;
      return {
        value: { signatures: [{ label, parameters: parameters.map((span) => ({ label: span })), ...(documentation === undefined ? {} : { documentation: { value: documentation } }) }], activeSignature: 0, activeParameter },
        dispose: () => undefined,
      };
    },
  });
  // Docs link to HexDocs; the window itself opens nothing.
  const links = monaco.editor.registerLinkOpener({
    open: (link) => {
      if (link.scheme !== 'https') return false;
      window.iskorka.openLink(link.toString(true));
      return true;
    },
  });
  return { dispose: () => [completions, hovers, definitions, signatures, links].forEach((registered) => registered.dispose()) };
}
