import { describe, expect, it } from 'vitest';

import { environmentOf, environmentsFor, isCodeFile, languageOf, suggestedFileName } from '../src/shared/drafts.ts';

describe('the language and environment of a tab', () => {
  it('should make a draft Elixir when it runs on the BEAM', () => {
    expect(languageOf({ id: 'a', code: '' })).toBe('typescript');
    expect(languageOf({ id: 'a', code: '', environment: 'beam' })).toBe('elixir');
    expect(suggestedFileName({ id: 'a', code: ':ok', title: 'Hello', environment: 'beam' })).toBe('Hello.exs');
  });

  it('should take a file tab language from its extension and keep it on its engine', () => {
    const script = { id: 'a', code: '', file: '/p/script.exs' };
    expect(languageOf(script)).toBe('elixir');
    expect(environmentsFor(script)).toEqual(['beam']);
    expect(environmentOf(script)).toBe('beam');
    // A stored environment of the other engine is not where the file runs.
    expect(environmentOf({ ...script, environment: 'browser' })).toBe('beam');
    const page = { id: 'b', code: '', file: '/p/page.ts', environment: 'beam' as const };
    expect(environmentsFor(page)).toEqual(['node', 'browser', 'browser-node']);
    expect(environmentOf(page)).toBe('node');
  });

  it('should let a draft go to any environment and open Elixir and Gleam files', () => {
    expect(environmentsFor({ id: 'a', code: '' })).toEqual(['node', 'browser', 'browser-node', 'beam', 'gleam-js', 'gleam-beam']);
    expect(isCodeFile('/p/lib/app.ex')).toBe(true);
    expect(isCodeFile('/p/src/app.gleam')).toBe(true);
    expect(isCodeFile('/p/mix.lock')).toBe(false);
  });

  // A draft on a Gleam target is Gleam; a .gleam file stays with the Gleam engine.
  // On the BEAM too: a .gleam file switches between the two targets only.
  it('should take Gleam from a Gleam environment or a .gleam file, and keep a Gleam file on Gleam', () => {
    expect(languageOf({ id: 'a', code: '', environment: 'gleam-js' })).toBe('gleam');
    expect(languageOf({ id: 'a', code: '', environment: 'gleam-beam' })).toBe('gleam');
    const file = { id: 'b', code: '', file: '/p/src/app.gleam', environment: 'node' as const };
    expect(languageOf(file)).toBe('gleam');
    expect(environmentsFor(file)).toEqual(['gleam-js', 'gleam-beam']);
    expect(environmentOf(file)).toBe('gleam-js');
    expect(environmentOf({ ...file, environment: 'gleam-beam' })).toBe('gleam-beam');
    expect(suggestedFileName({ id: 'c', code: '', title: 'sum', environment: 'gleam-js' })).toBe('sum.gleam');
  });
});
