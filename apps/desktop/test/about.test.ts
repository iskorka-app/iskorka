import { describe, expect, it } from 'vitest';

import { isHttpsUrl, readableLicenseText } from '../src/shared/about.ts';

describe('isHttpsUrl', () => {
  it('should accept an https link', () => {
    expect(isHttpsUrl('https://github.com/iskorka-app/iskorka')).toBe(true);
    expect(isHttpsUrl('https://react.dev/#readme')).toBe(true);
  });

  it.each([
    ['a plain http link', 'http://example.com/'],
    ['a script URL', 'javascript:alert(1)'],
    ['a file URL', 'file:///etc/passwd'],
    ['a custom scheme', 'smb://server/share'],
    ['a link with credentials', 'https://user:secret@example.com/'],
    ['a malformed URL', 'not a url'],
    ['a link far longer than any the page has', `https://example.com/${'a'.repeat(4096)}`],
    ['something other than a string', 42],
  ])('should refuse %s', (_name, url) => {
    expect(isHttpsUrl(url)).toBe(false);
  });
});

describe('readableLicenseText', () => {
  it('should join the hard-wrapped lines of a paragraph and keep paragraphs apart', () => {
    const text = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files.\n\nTHE SOFTWARE IS PROVIDED "AS IS".\n';
    expect(readableLicenseText(text)).toBe(
      'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files.\n\nTHE SOFTWARE IS PROVIDED "AS IS".',
    );
  });

  it('should drop the indentation every line shares', () => {
    expect(readableLicenseText('    MIT License\n\n    Copyright (c) Microsoft Corporation.\n')).toBe('MIT License\n\nCopyright (c) Microsoft Corporation.');
  });

  it('should start every item of a list on its own line', () => {
    const text = 'Conditions:\n1. Redistributions of source code must retain\n   the above copyright notice.\n2. Redistributions in binary form\n   must reproduce it.';
    expect(readableLicenseText(text)).toBe('Conditions:\n1. Redistributions of source code must retain the above copyright notice.\n2. Redistributions in binary form must reproduce it.');
  });

  it('should keep a table or a rule as it is', () => {
    const table = 'Name        License\nreact       MIT\n==================';
    expect(readableLicenseText(table)).toBe(table);
  });

  it('should read Windows line endings', () => {
    expect(readableLicenseText('one\r\ntwo\r\n\r\nthree')).toBe('one two\n\nthree');
  });
});
