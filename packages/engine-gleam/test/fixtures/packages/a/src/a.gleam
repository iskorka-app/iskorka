//// Calls Erlang-only b: compiled again for JavaScript, it would fail, so a
//// JavaScript tab that imports it compiles only from the cache.

import b

pub fn greeting() -> String {
  "hello from a"
}

pub fn node() -> b.Node {
  b.node()
}
