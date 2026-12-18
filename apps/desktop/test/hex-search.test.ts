import { describe, expect, it } from 'vitest';

import { HexSearch } from '../src/main/hex-search.ts';

// Hex's API for the Packages panel of a Gleam tab: Gleam packages only,
// most downloaded first, and a package's versions.

const API = 'https://hex.example/api';

/** A fetch that answers one URL with `body`, and records what was asked. */
function fakeFetch(answers: Record<string, { status?: number; body: unknown }>): { fetch: typeof fetch; asked: string[] } {
  const asked: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    const answer = answers[url];
    if (!answer) throw new TypeError('fetch failed');
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { fetch, asked };
}

describe('Hex search', () => {
  it('should ask for Gleam packages, most downloaded first, and give each one its newest stable version', async () => {
    const url = `${API}/packages?search=${encodeURIComponent('json build_tool:gleam')}&sort=recent_downloads`;
    const { fetch, asked } = fakeFetch({
      [url]: {
        body: [
          { name: 'gleam_json', latest_stable_version: '3.1.0', latest_version: '3.1.0', meta: { description: 'Work with JSON in Gleam' } },
          { name: 'fresh', latest_stable_version: null, latest_version: '0.1.0-rc1', meta: {} },
        ],
      },
    });

    const result = await new HexSearch(API, fetch).search('json');

    expect(asked).toEqual([url]);
    expect(result).toEqual({
      ok: true,
      results: [
        { name: 'gleam_json', version: '3.1.0', description: 'Work with JSON in Gleam' },
        { name: 'fresh', version: '0.1.0-rc1', description: null },
      ],
    });
  });

  it("should list a package's versions as Hex orders them, newest first", async () => {
    const { fetch } = fakeFetch({ [`${API}/packages/gleam_json`]: { body: { name: 'gleam_json', releases: [{ version: '3.1.0' }, { version: '3.0.2' }] } } });
    expect(await new HexSearch(API, fetch).versions('gleam_json')).toEqual({ ok: true, versions: ['3.1.0', '3.0.2'] });
  });

  it('should say what went wrong when Hex cannot be reached or answers with an error', async () => {
    const { fetch } = fakeFetch({ [`${API}/packages/missing`]: { status: 404, body: { message: 'Page not found' } } });
    const hex = new HexSearch(API, fetch);

    expect(await hex.versions('missing')).toEqual({ ok: false, error: { code: 'EHEX', message: 'hex.pm answered 404 for missing.' } });
    expect(await hex.search('json')).toEqual({ ok: false, error: { code: 'EHEX', message: 'Could not reach hex.pm (fetch failed). Check the network or the proxy.' } });
  });
});
