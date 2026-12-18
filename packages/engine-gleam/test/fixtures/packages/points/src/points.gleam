//// A JavaScript package with FFI that takes the stdlib's classes, as Hex
//// packages do: a tab sees its values as Gleam values only if the package
//// and the tab share one stdlib and one prelude.

import gleam/option.{type Option}

pub type Point {
  Point(x: Int, y: Int)
}

pub fn origin() -> Point {
  Point(0, 0)
}

@external(javascript, "./points_ffi.mjs", "maybe_double")
pub fn maybe_double(x: Int) -> Option(Int)
