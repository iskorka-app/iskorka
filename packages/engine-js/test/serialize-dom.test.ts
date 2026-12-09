import { Window } from 'happy-dom';
import type { HTMLElement } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ValueRegistry, expandValue, serializeValue } from '../src/runtime/serialize.ts';

// DOM nodes in the output. The serializer meets the DOM only in
// a page; happy-dom stands in for one here, with its interfaces as globals.

const DOM_INTERFACES = ['Node', 'NodeList', 'HTMLCollection'] as const;
let window: Window;

beforeAll(() => {
  window = new Window();
  for (const name of DOM_INTERFACES) Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
});

afterAll(async () => {
  for (const name of DOM_INTERFACES) Reflect.deleteProperty(globalThis, name);
  await window.happyDOM.close();
});

function render(html: string): HTMLElement {
  const host = window.document.createElement('div');
  host.innerHTML = html;
  return host;
}

describe('serializeValue of DOM nodes', () => {
  it('should show an element with its attributes and its short text', () => {
    const heading = render('<h1 class="title" id="main">Hi</h1>').firstElementChild as HTMLElement;
    expect(serializeValue(heading)).toEqual({
      kind: 'node',
      nodeType: 1,
      name: 'h1',
      attributes: [
        { name: 'class', value: 'title' },
        { name: 'id', value: 'main' },
      ],
      text: 'Hi',
      childCount: 1,
    });
  });

  it('should count children without the indentation between them and open them through a handle', () => {
    const list = render('<ul>\n  <li>one</li>\n  <li data-x="2">two</li>\n</ul>').firstElementChild as HTMLElement;
    const registry = new ValueRegistry();
    const value = serializeValue(list, registry);
    expect(value).toMatchObject({ kind: 'node', name: 'ul', childCount: 2, handle: expect.any(Number) });
    expect(value).not.toHaveProperty('text');
    const handle = (value as { handle: number }).handle;
    expect(expandValue(registry, handle)).toEqual({
      kind: 'children',
      total: 2,
      children: [
        { value: { kind: 'node', nodeType: 1, name: 'li', text: 'one', childCount: 1 } },
        { value: { kind: 'node', nodeType: 1, name: 'li', attributes: [{ name: 'data-x', value: '2' }], text: 'two', childCount: 1 } },
      ],
    });
  });

  it('should show text and comment nodes by their data and an empty element as such', () => {
    const host = render('plain<!-- note --><br>');
    const [text, comment, lineBreak] = Array.from(host.childNodes);
    expect([serializeValue(text), serializeValue(comment), serializeValue(lineBreak)]).toEqual([
      { kind: 'node', nodeType: 3, name: '#text', text: 'plain', childCount: 0 },
      { kind: 'node', nodeType: 8, name: '#comment', text: ' note ', childCount: 0 },
      { kind: 'node', nodeType: 1, name: 'br', childCount: 0 },
    ]);
  });

  it('should show a document and a NodeList of elements', () => {
    expect(serializeValue(window.document)).toMatchObject({ kind: 'node', nodeType: 9, name: '#document' });
    const items = render('<p>a</p><p>b</p>').querySelectorAll('p');
    expect(serializeValue(items)).toEqual({
      kind: 'array',
      typeName: 'NodeList',
      length: 2,
      items: [
        { kind: 'node', nodeType: 1, name: 'p', text: 'a', childCount: 1 },
        { kind: 'node', nodeType: 1, name: 'p', text: 'b', childCount: 1 },
      ],
    });
  });

  it('should not run what the tab code put on a node itself', () => {
    const paragraph = render('<p>kept</p>').firstElementChild as HTMLElement;
    Object.defineProperty(paragraph, 'localName', {
      get: () => {
        throw new Error('ran tab code');
      },
    });
    expect(serializeValue(paragraph)).toMatchObject({ kind: 'node', name: 'p', text: 'kept' });
  });
});
