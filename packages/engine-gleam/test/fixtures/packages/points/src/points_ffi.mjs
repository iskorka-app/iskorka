import { Some } from "../gleam_stdlib/gleam/option.mjs";

export function maybe_double(x) {
  return new Some(x * 2);
}
