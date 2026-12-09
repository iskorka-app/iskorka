import { types as nodeTypes } from 'node:util';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

import { types as pageTypes } from '../src/runtime/util-types.ts';

const CHECKS = Object.keys(pageTypes).filter((name) => name !== 'isProxy') as Array<Exclude<keyof typeof pageTypes, 'isProxy'>>;

const otherRealm = vm.runInNewContext('[new Map(), new Set(), new Date(), /x/g, new Error("e"), new Uint8Array(2), Promise.resolve(), async () => {}, function* g() {}]') as unknown[];

const VALUES: Array<[string, unknown]> = [
  ['map', new Map()],
  ['set', new Set()],
  ['weak map', new WeakMap()],
  ['weak set', new WeakSet()],
  ['date', new Date()],
  ['regexp', /x/],
  ['RegExp.prototype', RegExp.prototype],
  ['error', new TypeError('t')],
  ['typed array', new Float64Array(1)],
  ['data view', new DataView(new ArrayBuffer(4))],
  ['array buffer', new ArrayBuffer(4)],
  ['shared array buffer', new SharedArrayBuffer(4)],
  ['promise', Promise.resolve(1)],
  ['async function', async () => 1],
  ['generator function', function* generator() {}],
  ['async generator function', async function* asyncGenerator() {}],
  ['plain object', {}],
  ['array', [1]],
  ['fake map', { [Symbol.toStringTag]: 'Map' }],
  ['fake date', { [Symbol.toStringTag]: 'Date' }],
  ['null', null],
  ['number', 1],
  ...otherRealm.map((value, index): [string, unknown] => [`other realm #${index}`, value]),
];

// The serializer's checks in the Browser environment's page
// must classify values the way node:util does in a run worker.
describe('util types for the page', () => {
  it.each(VALUES)('should classify %s like node:util', (_label, value) => {
    for (const check of CHECKS) expect([check, pageTypes[check](value)]).toEqual([check, nodeTypes[check](value)]);
  });
});
