#!/bin/sh
# Script: check public/install.sh without the network and without the real app.
#
# Created: 2026-11-26
# Last updated: 2026-12-18 (the installer leaves the quarantine flag alone)
# Status: active
#
# Purpose:
#   Runs the installer against a tiny fake app bundle and a fake GitHub
#   release (a JSON file read through file:// URLs) and checks what it does.
#
# Why this exists:
#   The installer replaces an app in the user's Applications folder. Its
#   failure paths must leave the old copy alone, and none of that can be
#   tried on a real install.
#
# What it checks:
#   1. a fresh install from the latest release, with no quarantine flag;
#   2. an update over an older copy, with nothing left behind;
#   3. a checksum mismatch, which stops before the old copy is touched;
#   4. a local zip with the quarantine flag: curl's copy of it has none;
#   5. a running app, which stops the installer;
#   6. Linux, which is pointed at the release page and gets nothing installed;
#   7. the zip picked for arm64, x86_64 and a universal-only release.
#
# When not to use:
#   It does not prove the real Electron bundle survives the zip round trip;
#   for that, run install.sh once with ISKORKA_ZIP pointing at a zip of a
#   real build and ISKORKA_INSTALL_DIR at a temporary folder.
#
# Inputs:   apps/site/public/install.sh
# Outputs:  PASS/FAIL lines; exit 1 if any check fails.
# Side effects:
#   A temporary folder, removed on exit. It never writes to /Applications
#   or ~/Applications, and it starts no app.
# Idempotency:  safe to rerun.
# Environment:  SHELLS (default "sh dash" when dash exists): the shells to run
#               the installer with.
#
# Usage:
#   sh apps/site/scripts/check-install.sh
#
# Related:  apps/site/README.md (Install script)
# Removal/deprecation:  keep while install.sh exists.

here="$(cd "$(dirname "$0")" && pwd)"
installer="$here/../public/install.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/check-install.XXXXXX")"
sleeper_pid=""
# The fake app is a script waiting on sleep: stop the sleep, then the script.
stop_sleeper() {
  [ -n "$sleeper_pid" ] || return 0
  pkill -P "$sleeper_pid" 2>/dev/null
  kill "$sleeper_pid" 2>/dev/null
  wait "$sleeper_pid" 2>/dev/null
  sleeper_pid=""
}
cleanup() {
  stop_sleeper
  rm -rf "$work"
}
trap cleanup EXIT

failures=0
pass() { printf 'PASS  %s\n' "$*"; }
flunk() { printf 'FAIL  %s\n' "$*"; failures=$((failures + 1)); }

# A bundle the installer accepts: Iskorka.app with a version marker.
make_zip() {
  version="$1" zip="$2"
  bundle="$work/build-$version/Iskorka.app"
  mkdir -p "$bundle/Contents/MacOS"
  printf '%s\n' "$version" >"$bundle/Contents/version.txt"
  printf '#!/bin/sh\nexit 0\n' >"$bundle/Contents/MacOS/Iskorka"
  chmod +x "$bundle/Contents/MacOS/Iskorka"
  ditto -c -k --keepParent "$bundle" "$zip"
}

# A GitHub release JSON for owner/repo, with the arm64 asset pointing at $1.
write_release() {
  arm_zip="$1" arm_digest="$2"
  mkdir -p "$work/api/repos/owner/repo/releases"
  cat >"$work/api/repos/owner/repo/releases/latest" <<JSON
{
  "tag_name": "v0.1.0",
  "name": "v0.1.0",
  "assets": [
    {
      "name": "Iskorka-0.1.0-arm64.dmg",
      "uploader": {
        "login": "someone"
      },
      "digest": null,
      "browser_download_url": "file:///nonexistent/Iskorka-0.1.0-arm64.dmg"
    },
    {
      "name": "Iskorka-0.1.0-arm64-mac.zip",
      "digest": "$arm_digest",
      "browser_download_url": "file://$arm_zip"
    },
    {
      "name": "Iskorka-0.1.0-mac.zip",
      "digest": null,
      "browser_download_url": "file:///nonexistent/Iskorka-0.1.0-mac.zip"
    }
  ]
}
JSON
}

sha() { printf 'sha256:%s' "$(shasum -a 256 "$1" | awk '{ print $1 }')"; }

run_installer() {
  shell="$1" dir="$2"
  shift 2
  env ISKORKA_INSTALL_DIR="$dir" ISKORKA_REPO=owner/repo ISKORKA_API="file://$work/api" "$@" \
    "$shell" "$installer" >"$work/out.txt" 2>&1
}

installed_version() { cat "$1/Iskorka.app/Contents/version.txt" 2>/dev/null; }

make_zip v1 "$work/v1.zip"
make_zip v2 "$work/v2.zip"

shells="${SHELLS:-sh}"
[ -z "${SHELLS:-}" ] && command -v dash >/dev/null 2>&1 && shells="sh dash"

for shell in $shells; do
  apps="$work/apps-$shell"

  write_release "$work/v1.zip" "$(sha "$work/v1.zip")"
  # The message check catches bash reading "$repo…" as a variable named "repo…".
  if run_installer "$shell" "$apps" && [ "$(installed_version "$apps")" = v1 ] \
    && grep -q 'release of owner/repo\.\.\.' "$work/out.txt" \
    && ! xattr -r "$apps/Iskorka.app" 2>/dev/null | grep -q com.apple.quarantine; then
    pass "$shell: fresh install"
  else
    flunk "$shell: fresh install"; cat "$work/out.txt"
  fi

  write_release "$work/v2.zip" "$(sha "$work/v2.zip")"
  if run_installer "$shell" "$apps" && [ "$(installed_version "$apps")" = v2 ] \
    && [ "$(ls "$apps")" = "Iskorka.app" ]; then
    pass "$shell: update over an older copy"
  else
    flunk "$shell: update over an older copy"; cat "$work/out.txt"
  fi

  write_release "$work/v1.zip" "sha256:0000000000000000000000000000000000000000000000000000000000000000"
  if ! run_installer "$shell" "$apps" && [ "$(installed_version "$apps")" = v2 ] \
    && grep -q 'does not match its SHA-256' "$work/out.txt"; then
    pass "$shell: checksum mismatch keeps the old copy"
  else
    flunk "$shell: checksum mismatch keeps the old copy"; cat "$work/out.txt"
  fi

  cp "$work/v1.zip" "$work/quarantined.zip"
  xattr -w com.apple.quarantine "0081;00000000;Safari;" "$work/quarantined.zip"
  if run_installer "$shell" "$apps" ISKORKA_ZIP="$work/quarantined.zip" \
    && [ "$(installed_version "$apps")" = v1 ] \
    && ! xattr -r "$apps/Iskorka.app" 2>/dev/null | grep -q com.apple.quarantine; then
    pass "$shell: local zip installs without the quarantine flag"
  else
    flunk "$shell: local zip installs without the quarantine flag"; cat "$work/out.txt"
  fi

  # A process whose command line is inside the installed bundle, like the running app.
  # A script, not a copy of /bin/sleep: macOS kills a copied system binary at launch.
  printf '#!/bin/sh\nsleep 30\n' >"$apps/Iskorka.app/Contents/MacOS/sleeper"
  chmod +x "$apps/Iskorka.app/Contents/MacOS/sleeper"
  "$apps/Iskorka.app/Contents/MacOS/sleeper" &
  sleeper_pid=$!
  write_release "$work/v2.zip" "$(sha "$work/v2.zip")"
  if ! run_installer "$shell" "$apps" && [ "$(installed_version "$apps")" = v1 ] \
    && grep -q 'is running' "$work/out.txt"; then
    pass "$shell: a running app stops the installer"
  else
    flunk "$shell: a running app stops the installer"; cat "$work/out.txt"
  fi
  stop_sleeper
  rm -f "$apps/Iskorka.app/Contents/MacOS/sleeper"

  # Linux, as uname tells it: the installer points at the release's downloads.
  mkdir -p "$work/linux-bin"
  printf '#!/bin/sh\necho Linux\n' >"$work/linux-bin/uname"
  chmod +x "$work/linux-bin/uname"
  if ! run_installer "$shell" "$work/apps-linux" PATH="$work/linux-bin:$PATH" \
    && [ ! -e "$work/apps-linux" ] \
    && grep -q 'https://github.com/owner/repo/releases/latest' "$work/out.txt"; then
    pass "$shell: on Linux, points at the release page"
  else
    flunk "$shell: on Linux, points at the release page"; cat "$work/out.txt"
  fi
done

# The picker on its own: the installer without its last line (the call to main).
sed '$d' "$installer" >"$work/functions.sh"
write_release "$work/v1.zip" "$(sha "$work/v1.zip")"
release="$work/api/repos/owner/repo/releases/latest"
picked_arm="$(. "$work/functions.sh"; pick_asset arm64 <"$release")"
picked_intel="$(. "$work/functions.sh"; pick_asset x86_64 <"$release")"
case "$picked_arm" in
  "file://$work/v1.zip sha256:"*) pass "picks the arm64 zip on Apple silicon" ;;
  *) flunk "picks the arm64 zip on Apple silicon: $picked_arm" ;;
esac
case "$picked_intel" in
  "file:///nonexistent/Iskorka-0.1.0-mac.zip null") pass "picks the Intel zip on Intel" ;;
  *) flunk "picks the Intel zip on Intel: $picked_intel" ;;
esac
cat >"$work/universal.json" <<'JSON'
{
  "assets": [
    {
      "name": "Iskorka-0.1.0-universal-mac.zip",
      "digest": "sha256:abc",
      "browser_download_url": "https://example.invalid/Iskorka-0.1.0-universal-mac.zip"
    }
  ]
}
JSON
picked_universal="$(. "$work/functions.sh"; pick_asset x86_64 <"$work/universal.json")"
case "$picked_universal" in
  "https://example.invalid/Iskorka-0.1.0-universal-mac.zip sha256:abc") pass "falls back to the universal zip" ;;
  *) flunk "falls back to the universal zip: $picked_universal" ;;
esac
# GitHub's CDN may hand out the release on one line, as cached for another
# client; a body may quote JSON of its own.
cat >"$work/one-line.json" <<'JSON'
{"tag_name":"v0.1.1","name":"Iskorka 0.1.1","body":"Not this: {\"name\": \"Iskorka-0.1.1-arm64-mac.zip\", \"browser_download_url\": \"https://example.invalid/body\"}","assets":[{"url":"https://example.invalid/1","name":"Iskorka-0.1.1-arm64-mac.zip","uploader":{"login":"someone"},"digest":"sha256:arm","browser_download_url":"https://example.invalid/Iskorka-0.1.1-arm64-mac.zip"},{"name":"Iskorka-0.1.1-mac.zip","digest":null,"browser_download_url":"https://example.invalid/Iskorka-0.1.1-mac.zip"}]}
JSON
picked_one_line_arm="$(. "$work/functions.sh"; pick_asset arm64 <"$work/one-line.json")"
picked_one_line_intel="$(. "$work/functions.sh"; pick_asset x86_64 <"$work/one-line.json")"
if [ "$picked_one_line_arm" = "https://example.invalid/Iskorka-0.1.1-arm64-mac.zip sha256:arm" ] \
  && [ "$picked_one_line_intel" = "https://example.invalid/Iskorka-0.1.1-mac.zip null" ]; then
  pass "reads a release sent on one line"
else
  flunk "reads a release sent on one line: '$picked_one_line_arm' '$picked_one_line_intel'"
fi

if [ "$failures" -gt 0 ]; then
  printf '%s check(s) failed\n' "$failures"
  exit 1
fi
printf 'all checks passed\n'
