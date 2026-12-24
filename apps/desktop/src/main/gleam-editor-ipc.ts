import { ipcMain } from 'electron';
import type { WebFrameMain } from 'electron';

import type { EditorCompletion, EditorQuery, GleamEditorService } from '@iskorka/engine-gleam/editor-service';

import { isDraftId } from '../shared/drafts.ts';
import { MAX_FILE_LENGTH } from '../shared/files.ts';
import { GLEAM_EDITOR_COMPLETE_CHANNEL } from '../shared/gleam-editor.ts';

const isIndex = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0;

/** A GleamEditorRequest as the service takes it; undefined for anything else. */
export function editorQuery(value: unknown): EditorQuery | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { draftId, source, position, target } = value as Record<string, unknown>;
  if (!isDraftId(draftId) || typeof source !== 'string' || source.length > MAX_FILE_LENGTH || (target !== 'javascript' && target !== 'erlang')) return undefined;
  if (typeof position !== 'object' || position === null) return undefined;
  const { line, character } = position as Record<string, unknown>;
  return isIndex(line) && isIndex(character) ? { tab: draftId, source, position: { line, character }, target } : undefined;
}

export function registerGleamEditorIpc(editor: GleamEditorService, isTrustedSender: (frame: WebFrameMain | null) => boolean): void {
  ipcMain.handle(GLEAM_EDITOR_COMPLETE_CHANNEL, (event, request: unknown): Promise<EditorCompletion[]> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${GLEAM_EDITOR_COMPLETE_CHANNEL}`);
    const query = editorQuery(request);
    return query ? editor.complete(query) : Promise.resolve([]);
  });
}
