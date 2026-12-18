import path from 'node:path';
import { fileURLToPath } from 'node:url';

// What scripts/vendor-gleam.mjs puts in vendor/: the compiler, the JavaScript
// prelude and the stdlib with the compiler's cache of it, all from one run, so
// the cache belongs to these sources. The app finds the folder in its
// resources; tests use the package's own.

/** The package's vendor/, as checked in. */
export const VENDOR_DIRECTORY = fileURLToPath(new URL('../vendor/', import.meta.url));

export interface VendorLayout {
  /** compiler-wasm's glue module and its binary. */
  compilerModule: string;
  compilerWasm: string;
  /** The one prelude every compiled module shares; `instanceof` on its classes needs one copy. */
  prelude: string;
  /** The JavaScript of the stdlib and glance, laid out as compiled modules of the package `library` import it. */
  stdlibJavaScript: string;
  /** Sources the compiler project gets in /src, and its cache of them for /build/_gleam_artefacts. */
  stdlibSources: string;
  stdlibCache: string;
  /** The BEAM target: the compiler project's sources (stdlib, gleam_erlang, gleam_otp) and their Erlang-target cache. */
  erlangSources: string;
  erlangCache: string;
  /** Their Erlang, generated and FFI, which the BEAM runner compiles with the user's OTP. */
  erlangModules: string;
  /** Record tag/arity → variant and labels of their types. */
  erlangLabels: string;
  manifest: string;
}

export function vendorLayout(root: string): VendorLayout {
  return {
    compilerModule: path.join(root, 'compiler', 'gleam_wasm.js'),
    compilerWasm: path.join(root, 'compiler', 'gleam_wasm_bg.wasm'),
    prelude: path.join(root, 'js', 'prelude.mjs'),
    stdlibJavaScript: path.join(root, 'js', 'library'),
    stdlibSources: path.join(root, 'stdlib', 'src'),
    stdlibCache: path.join(root, 'stdlib', 'cache'),
    erlangSources: path.join(root, 'erlang', 'src'),
    erlangCache: path.join(root, 'erlang', 'cache'),
    erlangModules: path.join(root, 'erlang', 'erl'),
    erlangLabels: path.join(root, 'erlang', 'labels.json'),
    manifest: path.join(root, 'manifest.json'),
  };
}

export const vendorPaths: VendorLayout = vendorLayout(VENDOR_DIRECTORY);

export interface VendorManifest {
  gleam: string;
  gleamStdlib: string;
  /** The compiler project's package name, which the cache and the imports carry. */
  packageName: string;
  downloads: Record<string, { url: string; sha256: string }>;
  /** The native gleam's release archive by `${platform}-${arch}`, which scripts/fetch-gleam.mjs fetches for each app build. */
  nativeGleam: Record<string, { url: string; sha256: string }>;
  /** Every vendored file but the manifest, by its path under vendor/ with forward slashes, to its sha256. */
  files: Record<string, string>;
}
