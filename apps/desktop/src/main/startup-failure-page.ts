import { DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME, themeById } from '../shared/themes.ts';
import type { Palette } from '../shared/themes.ts';

// The page of the window main opens when it fails before its own window
// (main/main-errors.ts): no preload, no app files, nothing to load, so it
// shows even when the build is broken. Its one script closes the window,
// which quits the app.

const escapeHtml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

/** The colours of a default theme: the user's choice is in settings, which may be what failed. */
function colours(themeId: string): string {
  const palette = themeById(themeId)?.palette as Palette;
  const { background, surface, foreground, muted, border, accent, error } = palette;
  return `--bg: ${background}; --surface: ${surface}; --fg: ${foreground}; --muted: ${muted}; --border: ${border}; --accent: ${accent}; --error: ${error};`;
}

export function startupFailurePage(appName: string, details: string): string {
  const name = escapeHtml(appName);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${name} could not start</title>
<style>
  :root { color-scheme: light dark; ${colours(DEFAULT_LIGHT_THEME)} }
  @media (prefers-color-scheme: dark) { :root { ${colours(DEFAULT_DARK_THEME)} } }
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; gap: 12px; box-sizing: border-box; padding: 28px 32px 24px; background: var(--bg); color: var(--fg); font: 13px/1.5 system-ui, sans-serif; }
  h1 { display: flex; align-items: center; gap: 10px; margin: 0; font-size: 18px; font-weight: 600; }
  h1::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--error); }
  p { margin: 0; color: var(--muted); }
  pre { flex: 1; min-height: 0; margin: 0; overflow: auto; padding: 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
  .actions { display: flex; justify-content: flex-end; }
  button { padding: 5px 16px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--fg); font: inherit; cursor: pointer; }
  button:hover { border-color: var(--accent); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
</head>
<body>
<h1>${name} could not start</h1>
<p>Something went wrong while ${name} was starting. Your drafts stay where they are. If this keeps happening, copy the text below into a bug report.</p>
<pre data-testid="startup-failure-details">${escapeHtml(details)}</pre>
<div class="actions"><button type="button" onclick="window.close()" autofocus>Quit</button></div>
</body>
</html>`;
}
