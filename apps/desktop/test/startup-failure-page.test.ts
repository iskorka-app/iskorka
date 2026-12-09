import { describe, expect, it } from 'vitest';

import { startupFailurePage } from '../src/main/startup-failure-page.ts';

describe('startupFailurePage', () => {
  it('should name the app and show the details as text, not markup', () => {
    const page = startupFailurePage('Iskorka', 'Error: <img src=x onerror=alert(1)> & "quotes"\n    at start (~/main.js:1:1)');
    expect(page).toContain('<h1>Iskorka could not start</h1>');
    expect(page).toContain('Error: &lt;img src=x onerror=alert(1)&gt; &amp; &quot;quotes&quot;');
    expect(page).not.toContain('<img');
  });

  it('should allow no scripts from anywhere and nothing to load', () => {
    const page = startupFailurePage('Iskorka', 'Error: boom');
    expect(page).toMatch(/<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">/);
  });
});
