import type { CompileTarget } from '@iskorka/engine-gleam/compiler';
import type { EditorPosition } from '@iskorka/engine-gleam/editor-service';
import type { FormatResult } from '@iskorka/engine-gleam/format';

import type { Environment } from './drafts.ts';

// What the editor of a Gleam tab asks about its code: the renderer asks main,
// main asks the language server of the app's gleam. No answer is an empty
// one; errors in the code are the run's to show.

/** Renderer → main: what can be typed at a place in a Gleam tab (payload: GleamEditorRequest). */
export const GLEAM_EDITOR_COMPLETE_CHANNEL = 'gleam-editor:complete';

/** Renderer → main: the type and docs of the name at a place (payload: GleamEditorRequest). */
export const GLEAM_EDITOR_HOVER_CHANNEL = 'gleam-editor:hover';
/** Renderer → main: the function whose arguments are typed at a place (payload: GleamEditorRequest). */
export const GLEAM_EDITOR_SIGNATURE_CHANNEL = 'gleam-editor:signature';

/** Renderer → main: where the name at a place is defined (payload: GleamEditorRequest). */
export const GLEAM_EDITOR_DEFINITION_CHANNEL = 'gleam-editor:definition';

/** Renderer → main: a Gleam tab's code as `gleam format` writes it (payload: the code). */
export const GLEAM_FORMAT_CHANNEL = 'gleam-editor:format';

export type GleamFormatResult = FormatResult;
export type { EditorCompletion, EditorDefinition, EditorHover, EditorRange, EditorSignature, EditorSource } from '@iskorka/engine-gleam/editor-service';

/** A place in a tab's code, both as the language server counts: from 0, in UTF-16 code units. */
export interface GleamEditorRequest {
  draftId: string;
  source: string;
  position: EditorPosition;
  target: CompileTarget;
  /** The code is a package's, opened from a tab, not the tab's own. */
  isPackageSource?: boolean;
}

/** The target of a Gleam tab; JavaScript for one that has none. */
export const gleamTargetOf = (environment: Environment | null): CompileTarget => (environment === 'gleam-beam' ? 'erlang' : 'javascript');
