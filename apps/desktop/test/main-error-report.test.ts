import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { MainErrorReport } from '../src/main/main-error-report.ts';
import type { MainErrorReportOptions } from '../src/main/main-error-report.ts';
import type { MainErrorNotice } from '../src/shared/main-errors.ts';

// Built with the platform's separator, as os.homedir() and the profile path are.
const HOME = path.join(path.sep, 'Users', 'someone');
const NOW = new Date('2026-12-09T12:00:00.000Z');

let root: string | undefined;

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function report(options: Partial<MainErrorReportOptions> = {}) {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-main-errors-'));
  const logFolder = path.join(root, 'logs');
  const errors = new MainErrorReport({ logFolder: () => logFolder, version: '0.1.0', platform: 'darwin-arm64', home: HOME, now: () => NOW, ...options });
  const log = (name = 'main.log'): string => readFileSync(path.join(logFolder, name), 'utf8');
  return { errors, logFolder, log };
}

/** An error whose stack names a place in the user's home, as a real one does. */
function thrown(message: string, place = 'updates.js:10:5'): Error {
  const error = new Error(message);
  error.stack = `Error: ${message}\n    at tick (${HOME}/Applications/Iskorka.app/main/${place})`;
  return error;
}

describe('MainErrorReport', () => {
  it('should write the time, source, version and stack to main.log', () => {
    const { errors, log } = report();
    errors.report(thrown('boom'), 'uncaught');
    const written = log();
    expect(written).toContain('2026-12-09T12:00:00.000Z uncaught Iskorka 0.1.0 darwin-arm64');
    expect(written).toContain('Error: boom');
    expect(written).toContain('at tick (');
  });

  it('should show the first line of the message in the notice', () => {
    const { errors } = report();
    errors.report(thrown('cannot read the file\nmore lines here'), 'uncaught');
    expect(errors.notice()).toMatchObject({ message: 'cannot read the file', count: 1 });
  });

  it('should count a repeat of the same error instead of showing another', () => {
    const { errors } = report();
    errors.report(thrown('boom'), 'uncaught');
    errors.report(thrown('boom'), 'uncaught');
    expect(errors.notice()).toMatchObject({ message: 'boom', count: 2 });
  });

  it('should show a different error in place of the last one', () => {
    const { errors } = report();
    errors.report(thrown('boom'), 'uncaught');
    errors.report(thrown('boom', 'file-watch.js:3:1'), 'uncaught');
    expect(errors.notice()).toMatchObject({ message: 'boom', count: 1 });
  });

  it('should keep a dismissed error hidden when it repeats, and show a new one', () => {
    const { errors, log } = report();
    errors.report(thrown('every tick'), 'uncaught');
    errors.dismiss();
    expect(errors.notice()).toBeNull();
    errors.report(thrown('every tick'), 'uncaught');
    expect(errors.notice()).toBeNull();
    // Hidden is not lost: the log has each one.
    expect(log().match(/every tick/g)).toHaveLength(2);
    errors.report(thrown('something else'), 'rejection');
    expect(errors.notice()).toMatchObject({ message: 'something else', count: 1 });
  });

  it('should tell its listeners about each change', () => {
    const { errors } = report();
    const seen: Array<MainErrorNotice | null> = [];
    const off = errors.onChange((notice) => seen.push(notice));
    errors.report(thrown('boom'), 'uncaught');
    errors.dismiss();
    off();
    errors.report(thrown('later'), 'uncaught');
    expect(seen.map((notice) => notice?.message ?? null)).toEqual(['boom', null]);
  });

  it('should put the version, platform, stack and log in the details, with the home folder as ~', () => {
    // A home of its own in the temporary folder, so the log really is written there and no test writes outside it.
    root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-main-errors-'));
    const home = root;
    const errors = new MainErrorReport({ logFolder: () => path.join(home, 'Library', 'Iskorka', 'logs'), version: '0.1.0', platform: 'darwin-arm64', home, now: () => NOW });
    const error = new Error('boom');
    error.stack = `Error: boom\n    at tick (${home}/Applications/Iskorka.app/main/updates.js:10:5)`;
    errors.report(error, 'rejection');
    const details = errors.notice()?.details ?? '';
    expect(details).toContain('Iskorka 0.1.0 on darwin-arm64');
    expect(details).toContain('2026-12-09T12:00:00.000Z, rejection');
    expect(details).toContain('at tick (~/Applications/Iskorka.app/main/updates.js:10:5)');
    expect(details).toContain(`Log: ${path.join('~', 'Library', 'Iskorka', 'logs', 'main.log')}`);
    expect(details).not.toContain(home);
  });

  it('should hide a Windows home folder however the stack spells it', () => {
    const { errors } = report({ home: 'C:\\Users\\someone' });
    const error = new Error('boom');
    error.stack = 'Error: boom\n    at C:\\Users\\someone\\app\\main.js:1:1\n    at file:///C:/Users/someone/app/index.js:2:2';
    errors.report(error, 'uncaught');
    const details = errors.notice()?.details ?? '';
    expect(details).toContain('at ~\\app\\main.js:1:1');
    expect(details).toContain('at file:///~/app/index.js:2:2');
  });

  it('should move a full main.log to main.1.log and start a new one', () => {
    const { errors, logFolder, log } = report({ maxLogBytes: 300 });
    errors.report(thrown('first'), 'uncaught');
    errors.report(thrown('second'), 'uncaught');
    errors.report(thrown('third'), 'uncaught');
    expect(statSync(path.join(logFolder, 'main.log')).size).toBeLessThanOrEqual(300);
    expect(log()).toContain('third');
    expect(log('main.1.log')).toContain('second');
    expect(existsSync(path.join(logFolder, 'main.2.log'))).toBe(false);
  });

  it('should still show the error when the log cannot be written', () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-main-errors-'));
    // A file where the folder should be: every write fails.
    const blocked = path.join(root, 'logs');
    writeFileSync(blocked, '');
    const errors = new MainErrorReport({ logFolder: () => blocked, version: '0.1.0', platform: 'linux-x64', home: HOME, now: () => NOW });
    expect(() => errors.report(thrown('boom'), 'uncaught')).not.toThrow();
    expect(errors.notice()).toMatchObject({ message: 'boom', count: 1 });
    // The details say the log did not get it, and where it should have been.
    expect(errors.notice()?.details).toContain(`Log: not written to ${path.join(blocked, 'main.log')}`);
  });

  it('should log the error it was caused by', () => {
    const { errors, log } = report();
    errors.report(new Error('The drafts were not saved', { cause: thrown('ENOSPC: no space left on device') }), 'ipc:drafts:save');
    expect(errors.notice()?.message).toBe('The drafts were not saved');
    expect(log()).toMatch(/Error: The drafts were not saved\n[\s\S]*Caused by: Error: ENOSPC: no space left on device\n\s+at tick/);
    expect(errors.notice()?.details).toContain('Caused by: Error: ENOSPC');
  });

  it('should stop following causes that go round in a circle', () => {
    const { errors, log } = report();
    const first = new Error('first');
    const second = new Error('second', { cause: first });
    first.cause = second;
    expect(() => errors.report(first, 'uncaught')).not.toThrow();
    expect(log()).toContain('Caused by: Error: second');
  });

  it('should still show the error when the log folder cannot even be named', () => {
    const errors = new MainErrorReport({
      logFolder: () => {
        throw new Error('no userData yet');
      },
      version: '0.1.0',
      platform: 'linux-x64',
      home: HOME,
      now: () => NOW,
    });
    expect(() => errors.report(thrown('boom'), 'uncaught')).not.toThrow();
    expect(errors.notice()).toMatchObject({ message: 'boom', count: 1 });
    expect(errors.notice()?.details).toMatch(/\nLog: not written$/);
  });

  it('should take a rejection that is not an Error', () => {
    const { errors, log } = report();
    errors.report('plain text reason', 'rejection');
    errors.report(undefined, 'rejection');
    errors.report({ toString: () => { throw new Error('no text'); } }, 'rejection');
    expect(errors.notice()?.message).toBe('[object with no text]');
    expect(log()).toContain('plain text reason');
    expect(log()).toContain('undefined');
  });

  it('should not let a failing listener stop the report', () => {
    const { errors, log } = report();
    errors.onChange(() => {
      throw new Error('listener broke');
    });
    expect(() => errors.report(thrown('boom'), 'uncaught')).not.toThrow();
    expect(log()).toContain('boom');
    expect(errors.notice()).toMatchObject({ message: 'boom' });
  });

  it('should write an error that has an owner to the log without a notice', () => {
    const { errors, log } = report();
    errors.log(thrown('the engine did not start'), 'engine:connect');
    expect(log()).toContain('engine:connect Iskorka 0.1.0');
    expect(log()).toContain('Error: the engine did not start');
    expect(errors.notice()).toBeNull();
  });
});
