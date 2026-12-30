import { ipcMain } from 'electron';
import type { WebFrameMain } from 'electron';

import type { EditorCompletion, EditorDefinition, EditorHover, EditorQuery, EditorSignature, GleamEditorService } from '@iskorka/engine-gleam/editor-service';
import { formatGleam } from '@iskorka/engine-gleam/format';
import { loadScriptParser } from '@iskorka/engine-gleam/script-parser';
import type { ScriptParser } from '@iskorka/engine-gleam/script-parser';
import type { VendorLayout } from '@iskorka/engine-gleam/vendor';

import { isDraftId } from '../shared/drafts.ts';
import { MAX_FILE_LENGTH } from '../shared/files.ts';
import { GLEAM_EDITOR_COMPLETE_CHANNEL, GLEAM_EDITOR_DEFINITION_CHANNEL, GLEAM_EDITOR_HOVER_CHANNEL, GLEAM_EDITOR_SIGNATURE_CHANNEL, GLEAM_FORMAT_CHANNEL } from '../shared/gleam-editor.ts';
import type { GleamFormatResult } from '../shared/gleam-editor.ts';

const isIndex = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0;

/** A GleamEditorRequest as the service takes it; undefined for anything else. */
export function editorQuery(value: unknown): EditorQuery | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { draftId, source, position, target, isPackageSource } = value as Record<string, unknown>;
  if (!isDraftId(draftId) || typeof source !== 'string' || source.length > MAX_FILE_LENGTH || (target !== 'javascript' && target !== 'erlang')) return undefined;
  if (typeof position !== 'object' || position === null) return undefined;
  const { line, character } = position as Record<string, unknown>;
  return isIndex(line) && isIndex(character) ? { tab: draftId, source, position: { line, character }, target, isPackageSource: isPackageSource === true } : undefined;
}

export function registerGleamEditorIpc(editor: GleamEditorService, isTrustedSender: (frame: WebFrameMain | null) => boolean): void {
  /** Answers a channel with what `ask` finds, or `none` for a request that is not one. */
  const answer = <T>(channel: string, ask: (query: EditorQuery) => Promise<T>, none: T): void => {
    ipcMain.handle(channel, (event, request: unknown): Promise<T> => {
      if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${channel}`);
      const query = editorQuery(request);
      return query ? ask(query) : Promise.resolve(none);
    });
  };
  answer<EditorCompletion[]>(GLEAM_EDITOR_COMPLETE_CHANNEL, (query) => editor.complete(query), []);
  answer<EditorHover | null>(GLEAM_EDITOR_HOVER_CHANNEL, (query) => editor.hover(query), null);
  // A source longer than a tab may be could not be asked about in turn.
  const definition = async (query: EditorQuery): Promise<EditorDefinition | null> => {
    const found = await editor.definition(query);
    return found?.source && found.source.text.length > MAX_FILE_LENGTH ? null : found;
  };
  answer<EditorDefinition | null>(GLEAM_EDITOR_DEFINITION_CHANNEL, definition, null);
  answer<EditorSignature | null>(GLEAM_EDITOR_SIGNATURE_CHANNEL, (query) => editor.signature(query), null);
}

export interface GleamFormatOptions {
  /** The native gleam. */
  gleam: string;
  vendor: VendorLayout;
}

export function registerGleamFormatIpc({ gleam, vendor }: GleamFormatOptions, isTrustedSender: (frame: WebFrameMain | null) => boolean): void {
  /** Loads with the first format. */
  let parser: Promise<ScriptParser> | undefined;
  ipcMain.handle(GLEAM_FORMAT_CHANNEL, async (event, source: unknown): Promise<GleamFormatResult> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${GLEAM_FORMAT_CHANNEL}`);
    if (typeof source !== 'string' || source.length > MAX_FILE_LENGTH) return { ok: false, error: 'the code is too long' };
    try {
      parser ??= loadScriptParser(vendor);
      return await formatGleam(source, { gleam, parser: await parser });
    } catch (error) {
      parser = undefined;
      return { ok: false, error: `the Gleam parser did not load (${error instanceof Error ? error.message : String(error)})` };
    }
  });
}
