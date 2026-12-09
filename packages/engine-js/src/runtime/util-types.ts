// The `types` of node:util the serializer uses, for the Browser environment's
// page: its build maps `node:util` here. Built-ins are told apart by their own
// brand checks (a method that throws on anything else), so values from any
// realm and objects that fake Symbol.toStringTag are classified right. Tags
// stand in where a check would act on the value (a promise's `then` marks it
// handled). A Proxy cannot be detected from inside a page.

const tag = (value: unknown): string => Object.prototype.toString.call(value);

function passes(check: (value: unknown) => unknown, value: unknown): boolean {
  if (typeof value !== 'object' && typeof value !== 'function') return false;
  if (value === null) return false;
  try {
    check(value);
    return true;
  } catch {
    return false;
  }
}

function getter(prototype: object, key: PropertyKey): (value: unknown) => unknown {
  const get = Object.getOwnPropertyDescriptor(prototype, key)?.get;
  if (!get) throw new Error(`no getter ${String(key)}`);
  return (value) => Reflect.apply(get, value, []);
}

const typedArrayTag = getter(Object.getPrototypeOf(Int8Array.prototype) as object, Symbol.toStringTag);
const mapSize = getter(Map.prototype, 'size');
const setSize = getter(Set.prototype, 'size');
const arrayBufferLength = getter(ArrayBuffer.prototype, 'byteLength');
const sharedBufferLength = typeof SharedArrayBuffer === 'function' ? getter(SharedArrayBuffer.prototype, 'byteLength') : undefined;
const dataViewLength = getter(DataView.prototype, 'byteLength');
const regExpSource = getter(RegExp.prototype, 'source');

export const types = {
  isAsyncFunction: (value: unknown): boolean => tag(value) === '[object AsyncFunction]' || tag(value) === '[object AsyncGeneratorFunction]',
  isGeneratorFunction: (value: unknown): boolean => tag(value) === '[object GeneratorFunction]' || tag(value) === '[object AsyncGeneratorFunction]',
  isNativeError: (value: unknown): boolean => tag(value) === '[object Error]',
  isTypedArray: (value: unknown): boolean => typeof value === 'object' && value !== null && typedArrayTag(value) !== undefined,
  isProxy: (_value: unknown): boolean => false,
  isPromise: (value: unknown): boolean => tag(value) === '[object Promise]',
  isDate: (value: unknown): boolean => passes((date) => Date.prototype.getTime.call(date), value),
  // RegExp.prototype itself answers `source` without being a regular expression.
  isRegExp: (value: unknown): boolean => value !== RegExp.prototype && passes(regExpSource, value),
  isMap: (value: unknown): boolean => passes(mapSize, value),
  isSet: (value: unknown): boolean => passes(setSize, value),
  isWeakMap: (value: unknown): boolean => passes((map) => WeakMap.prototype.has.call(map as WeakMap<object, unknown>, {}), value),
  isWeakSet: (value: unknown): boolean => passes((set) => WeakSet.prototype.has.call(set as WeakSet<object>, {}), value),
  isAnyArrayBuffer: (value: unknown): boolean => passes(arrayBufferLength, value) || (sharedBufferLength !== undefined && passes(sharedBufferLength, value)),
  isDataView: (value: unknown): boolean => passes(dataViewLength, value),
};
