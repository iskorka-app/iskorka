// Script: Real-pointer probe of the macOS system cursor.
//
// Created: 2026-11-24
// Status: active
//
// Purpose:
//   Move the real mouse pointer back and forth between two screen points and
//   record which system cursor macOS shows, about once a millisecond.
//
// Context:
//   On macOS 26, Electron windows flicker the cursor back to the arrow on every
//   mouse move (electron/electron#54817). The page's CSS cursor stays right,
//   so Playwright cannot see the bug; only the window server can.
//
// Why this exists:
//   To prove the arrow-only workaround removes the flicker, and to tell when an
//   Electron update fixes the bug so the workaround can go.
//
// When to use:
//   Through e2e/pointer-flicker.spec.ts (ISKORKA_REAL_MOUSE=1), or by hand
//   with any window under the two points.
//
// When not to use:
//   In CI or unattended: it takes over the user's pointer for a few seconds.
//
// Inputs:
//   --from x,y and --to x,y in global display points (origin at the top left of
//   the main display), --duration-ms (default 3000), --settle-ms (default 400).
//
// Outputs:
//   One JSON line on stdout: samples, moves, cursor kinds with sample counts,
//   the number of cursor changes and the first changes with their times.
//
// Side effects:
//   Posts synthetic mouse-moved events, then puts the pointer back where it was.
//
// Safety:
//   Needs Accessibility permission for the terminal that runs it; without it,
//   it exits with code 3 before moving anything. No clicks, no keys.
//
// Idempotency / Resume:
//   Safe to rerun; nothing is written. No resume, a run lasts seconds.
//
// Environment:
//   macOS with Xcode command line tools (swift). No variables.
//
// Usage:
//   swift e2e/support/cursor-probe.swift --from 300,300 --to 700,300 --duration-ms 3000
//
// Related:
//   e2e/pointer-flicker.spec.ts, src/main/arrow-cursor.ts, electron/electron#54817
//
// Removal/deprecation:
//   Delete together with the arrow-only workaround once Electron fixes #54817.

import AppKit
import ApplicationServices

let MOVE_INTERVAL_MS = 8.0
let SAMPLE_INTERVAL_US: UInt32 = 500
let SWEEP_MS = 1000.0
let TIMELINE_LIMIT = 40

func argument(_ name: String) -> String? {
  let arguments = CommandLine.arguments
  guard let index = arguments.firstIndex(of: name), index + 1 < arguments.count else { return nil }
  return arguments[index + 1]
}

func point(_ text: String) -> CGPoint? {
  let parts = text.split(separator: ",").compactMap { Double($0) }
  return parts.count == 2 ? CGPoint(x: parts[0], y: parts[1]) : nil
}

func fail(_ code: Int32, _ message: String) -> Never {
  FileHandle.standardError.write("\(message)\n".data(using: .utf8)!)
  exit(code)
}

guard let from = argument("--from").flatMap(point), let to = argument("--to").flatMap(point) else {
  fail(2, "usage: swift cursor-probe.swift --from x,y --to x,y [--duration-ms 3000] [--settle-ms 400]")
}
let durationMs = argument("--duration-ms").flatMap { Double($0) } ?? 3000
let settleMs = argument("--settle-ms").flatMap { Double($0) } ?? 400
guard AXIsProcessTrusted() else { fail(3, "no Accessibility permission: the pointer cannot be moved") }

func move(to target: CGPoint) {
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: target, mouseButton: .left)?.post(tap: .cghidEventTap)
}

/// Cursors have no names here; the hot spot and image size tell them apart.
func currentCursor() -> String {
  guard let cursor = NSCursor.currentSystem else { return "none" }
  return "hotspot \(Int(cursor.hotSpot.x)),\(Int(cursor.hotSpot.y)) size \(Int(cursor.image.size.width))x\(Int(cursor.image.size.height))"
}

func milliseconds(since start: DispatchTime) -> Double {
  Double(DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1_000_000
}

let original = CGEvent(source: nil)?.location
move(to: from)
usleep(UInt32(settleMs * 1000))

let start = DispatchTime.now()
var kinds: [String: Int] = [:]
var timeline: [[String: Any]] = []
var changes = 0
var samples = 0
var moves = 0
var previous = currentCursor()
var nextMoveMs = 0.0
while true {
  let elapsed = milliseconds(since: start)
  if elapsed >= durationMs { break }
  if elapsed >= nextMoveMs {
    // Back and forth along the segment, one way per SWEEP_MS.
    let phase = elapsed.truncatingRemainder(dividingBy: 2 * SWEEP_MS) / SWEEP_MS
    let progress = phase <= 1 ? phase : 2 - phase
    move(to: CGPoint(x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress))
    moves += 1
    nextMoveMs += MOVE_INTERVAL_MS
  }
  let cursor = currentCursor()
  samples += 1
  kinds[cursor, default: 0] += 1
  if cursor != previous {
    changes += 1
    if timeline.count < TIMELINE_LIMIT { timeline.append(["ms": Int(elapsed), "cursor": cursor]) }
    previous = cursor
  }
  usleep(SAMPLE_INTERVAL_US)
}

if let original { move(to: original) }
let report: [String: Any] = ["samples": samples, "moves": moves, "kinds": kinds, "changes": changes, "timeline": timeline]
let json = try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys])
print(String(data: json, encoding: .utf8)!)
