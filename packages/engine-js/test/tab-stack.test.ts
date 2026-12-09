import { describe, expect, it } from 'vitest';

import { tabStack } from '../src/runtime/worker-messages.ts';

describe('tabStack', () => {
  it('should name the tab file without its folders, spaces in them included', () => {
    const stack = 'Error: boom\n    at fail (/Users/me/Library/Application Support/Iskorka/drafts/a/__entry__.tsx:1:28)\n    at /Users/me/Library/Application Support/Iskorka/drafts/a/__entry__.tsx:2:1';
    expect(tabStack(stack)).toBe('Error: boom\n    at fail (__entry__.tsx:1:28)\n    at __entry__.tsx:2:1');
  });

  it('should name the tab file without its folders on Windows and in a file URL', () => {
    expect(tabStack('Error: boom\n    at fail (C:\\Users\\me\\AppData\\Roaming\\Iskorka\\drafts\\a\\__entry__.tsx:1:28)')).toBe('Error: boom\n    at fail (__entry__.tsx:1:28)');
    expect(tabStack('Error: boom\n    at file:///C:/Users/me/drafts/a/__entry__.tsx:2:1')).toBe('Error: boom\n    at __entry__.tsx:2:1');
  });

  it('should keep the frames of a package the tab called, above the tab frames', () => {
    const stack = 'Error: bad\n    at check (/store/node_modules/lib/index.js:3:9)\n    at /tmp/a/__entry__.tsx:1:1\n    at ModuleJob.run (node:internal/modules/esm/module_job:561:25)\n    at async run (file:///app/out/main/chunks/run-worker.js:3873:21)';
    expect(tabStack(stack)).toBe('Error: bad\n    at check (/store/node_modules/lib/index.js:3:9)\n    at __entry__.tsx:1:1');
  });

  it('should keep a stack without tab frames but leave out Node internals', () => {
    const stack = "Error: Cannot find package 'nope'\n    at packageResolve (node:internal/modules/esm/resolve:873:9)\n    at /store/node_modules/lib/index.js:1:1";
    expect(tabStack(stack)).toBe("Error: Cannot find package 'nope'\n    at /store/node_modules/lib/index.js:1:1");
  });
});
