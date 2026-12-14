#!/bin/sh
# Script: install the app on macOS from its latest GitHub release.
#
# Created: 2026-11-26
# Last updated: 2026-12-14 (reads a release JSON sent on one line; Windows and
#   Linux are pointed at the release page)
# Status: active
#
# Purpose:
#   One command installs the app: curl -fsSL <site>/install.sh | sh
#
# Context:
#   The app has no Apple Developer ID yet, so it is not notarized. A zip
#   downloaded in a browser gets the quarantine flag, and Gatekeeper then
#   blocks the app until the user finds System Settings → Privacy & Security →
#   Open Anyway. curl sets no quarantine flag, so an app installed by this
#   script opens with a double click. Updating means running the command again.
#
# When to use:
#   On macOS 12 or later, Apple silicon or Intel.
#
# When not to use:
#   Windows and Linux: their installer, AppImage and .deb are downloaded from
#   the release page; on those systems the script says where and stops.
#
# Inputs:
#   The latest release of REPO on GitHub (or the tag in ISKORKA_VERSION):
#   the zip electron-builder makes for the Mac's architecture, picked by name:
#     arm64:  *-arm64-mac.zip, else *-universal-mac.zip
#     x86_64: *-mac.zip without arm64 or universal, else *-universal-mac.zip
#
# Outputs:
#   <install dir>/<APP_NAME>.app, replacing an older copy.
#
# Side effects:
#   - Downloads into a temporary folder that is removed on exit.
#   - Writes only the app bundle in the install dir; never uses sudo.
#   - Removes the quarantine flag from the installed bundle.
#
# Safety:
#   - Stops if the app is running: replacing a running app breaks it.
#   - Checks the zip against the SHA-256 GitHub publishes for the asset,
#     when GitHub has one.
#   - The old copy is moved aside first and put back if the new one cannot
#     be moved in; Ctrl+C is ignored during that swap.
#   - The body is one function called on the last line, so a download cut
#     short runs nothing.
#
# Idempotency:
#   Safe to rerun. Each run installs the release it resolves, over the old one.
#
# Environment (all optional):
#   ISKORKA_INSTALL_DIR  where the app goes (default /Applications, or
#                            ~/Applications when /Applications is not writable)
#   ISKORKA_VERSION      a release tag instead of the latest release
#   ISKORKA_REPO         owner/name on GitHub instead of REPO below
#   ISKORKA_API          the GitHub API base URL (tests point it at a file://)
#   ISKORKA_ZIP          a zip path or URL to install instead of a release
#
# Usage:
#   curl -fsSL https://iskorka.app/install.sh | sh
#   curl -fsSL https://iskorka.app/install.sh | ISKORKA_VERSION=v0.1.0 sh
#   ISKORKA_INSTALL_DIR="$HOME/Applications" sh install.sh
#
# Related:
#   apps/site/README.md (Install script), apps/desktop/electron-builder.yml
#   (productName and the release zip names).
#
# Removal/deprecation:
#   Keep while the app ships without notarization. Once notarized builds and
#   auto-update exist, keep it as the terminal install route or remove it
#   together with its mention on the page.
#
# APP_NAME is productName in apps/desktop/package.json: the release zips hold
# <APP_NAME>.app. REPO is the public repository, which opens with the first
# release.

APP_NAME="Iskorka"
REPO="iskorka-app/iskorka"

say() {
  printf '%s\n' "$*"
}

fail() {
  printf 'install: %s\n' "$*" >&2
  exit 1
}

# The Mac's own architecture, even when this shell runs under Rosetta.
mac_arch() {
  if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = "1" ]; then
    echo arm64
  else
    uname -m
  fi
}

# Prints "url digest" of the release asset for the architecture in $1, read
# from the GitHub release JSON on stdin. GitHub sends it pretty-printed to
# curl, but its CDN may hand out a copy cached on one line for another client,
# so the first awk puts each field on a line of its own. Inside a JSON string a
# quote is always escaped, so ," and {" occur only between fields.
pick_asset() {
  awk '{ gsub(/,"/, ",\n\""); gsub(/\{"/, "{\n\""); print }' | awk -v arch="$1" '
    /"name":/ { name = $0; sub(/.*"name": *"/, "", name); sub(/".*/, "", name) }
    /"digest":/ { digest = $0; sub(/.*"digest": *"?/, "", digest); sub(/"?,?$/, "", digest) }
    /"browser_download_url":/ {
      url = $0; sub(/.*"browser_download_url": *"/, "", url); sub(/".*/, "", url)
      if (name ~ /-universal-mac\.zip$/) universal = url " " digest
      else if (name ~ /-arm64-mac\.zip$/) arm = url " " digest
      else if (name ~ /-mac\.zip$/) intel = url " " digest
      name = ""; digest = ""
    }
    END {
      if (arch == "arm64") pick = arm != "" ? arm : universal
      else pick = intel != "" ? intel : universal
      if (pick != "") print pick
    }
  '
}

main() {
  repo="${ISKORKA_REPO:-$REPO}"
  [ "$(uname -s)" = "Darwin" ] \
    || fail "this installs the macOS app. For Windows and Linux, download it from https://github.com/$repo/releases/latest"

  arch="$(mac_arch)"
  case "$arch" in
    arm64 | x86_64) ;;
    *) fail "unsupported Mac architecture: $arch" ;;
  esac

  if [ -n "${ISKORKA_INSTALL_DIR:-}" ]; then
    install_dir="$ISKORKA_INSTALL_DIR"
  elif [ -w /Applications ]; then
    install_dir="/Applications"
  else
    install_dir="$HOME/Applications"
  fi
  mkdir -p "$install_dir" || fail "cannot create $install_dir"
  [ -w "$install_dir" ] || fail "cannot write to $install_dir; set ISKORKA_INSTALL_DIR to a folder you own."
  target="$install_dir/$APP_NAME.app"

  if pgrep -f "$target/Contents/MacOS/" >/dev/null 2>&1; then
    fail "$APP_NAME is running. Quit it, then run the command again."
  fi

  work="$(mktemp -d "${TMPDIR:-/tmp}/$APP_NAME-install.XXXXXX")" || fail "cannot create a temporary folder"
  trap 'rm -rf "$work"' EXIT
  trap 'exit 130' INT TERM

  digest=""
  if [ -n "${ISKORKA_ZIP:-}" ]; then
    url="$ISKORKA_ZIP"
    case "$url" in
      *://*) ;;
      *) url="file://$(cd "$(dirname "$url")" && pwd)/$(basename "$url")" ;;
    esac
  else
    api="${ISKORKA_API:-https://api.github.com}"
    if [ -n "${ISKORKA_VERSION:-}" ]; then
      release_url="$api/repos/$repo/releases/tags/$ISKORKA_VERSION"
    else
      release_url="$api/repos/$repo/releases/latest"
    fi
    say "Looking up the release of ${repo}..."
    curl -fsSL -H 'Accept: application/vnd.github+json' "$release_url" -o "$work/release.json" \
      || fail "cannot read $release_url"
    picked="$(pick_asset "$arch" <"$work/release.json")"
    [ -n "$picked" ] || fail "the release has no macOS zip for $arch."
    url="${picked%% *}"
    digest="${picked#* }"
  fi

  say "Downloading $(basename "$url")..."
  curl -fL --progress-bar "$url" -o "$work/app.zip" || fail "download failed: $url"

  case "$digest" in
    sha256:*)
      actual="$(shasum -a 256 "$work/app.zip" | awk '{ print $1 }')"
      [ "sha256:$actual" = "$digest" ] || fail "the download does not match its SHA-256 on GitHub; nothing was installed."
      say "Checksum matches."
      ;;
  esac

  # ditto keeps the bundle's symlinks, permissions and signature intact.
  mkdir "$work/unpacked"
  ditto -x -k "$work/app.zip" "$work/unpacked" || fail "cannot unpack the zip"
  [ -d "$work/unpacked/$APP_NAME.app" ] || fail "the zip has no $APP_NAME.app"

  # Ctrl+C between the two moves would let the exit trap delete the old copy
  # with $work, so the swap ignores it. On another volume each mv is a copy.
  trap '' INT TERM
  if [ -e "$target" ]; then
    mv "$target" "$work/previous.app" || fail "cannot move the old $APP_NAME.app aside"
  fi
  if ! mv "$work/unpacked/$APP_NAME.app" "$target"; then
    [ -e "$work/previous.app" ] && mv "$work/previous.app" "$target"
    fail "cannot move $APP_NAME.app into $install_dir; the old copy is back."
  fi
  trap 'exit 130' INT TERM
  xattr -dr com.apple.quarantine "$target" 2>/dev/null || true

  say "Installed $target"
  say "Open it from $install_dir, or run: open \"$target\""
}

main "$@"
