#!/usr/bin/env bash
# G004 A 类验收：可由代理自动化的部分。
#
# 只读系统状态与隔离目录，不触碰真实的 ~/Library/Application Support/md-editor。
# 用法：G004_ROOT=<隔离根> bash scripts/acceptance/g004-macos.sh
set -uo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ROOT="${G004_ROOT:?set G004_ROOT to the isolated rehearsal root}"
APP="$repository_root/target/gpui-preview/Inkpoint GPUI Preview.app"
DATA="$ROOT/data"
LOGS="$ROOT/logs"
DOCS="$ROOT/docs"
INGRESS="$LOGS/ingress.log"
REAL="$HOME/Library/Application Support/md-editor"

pass=0
fail=0

# Every line also lands in a run log.
#
# A run whose output is only printed is a run that can be lost: piping through
# `tail` once discarded a failing line and left a 9/10 result with no way to
# find out which check failed. The log is written unconditionally so a failure
# can always be identified after the fact.
RUN_LOG="$LOGS/run-$(date +%Y%m%d-%H%M%S).log"
mkdir -p "$LOGS"

# The documents every delivery step opens.
#
# These used to be assumed present: the script launched `$DOCS/plain.md` and
# `$DOCS/含 空格#井号 中文.md` without ever writing them. A root that did not
# already contain them made `open` deliver nothing, so A2-A5 each burned their
# 30 s wait and reported "no ingress" -- four failures that look like delivery
# bugs and are actually missing fixtures. Creating them here makes a run from a
# bare `mktemp -d` root behave the same as one where someone prepared the files
# by hand.
#
# The names are load-bearing, not decoration: the space, the `#` and the CJK
# characters are what A4/A5 exercise, so they must not be simplified.
mkdir -p "$DOCS"
printf '# plain\n\nA paragraph.\n' > "$DOCS/plain.md"
printf '# 含 空格#井号 中文\n\n| 列一 | 列二 |\n| --- | --- |\n| a | b |\n\n中文 **强调** 文本。\n' \
  > "$DOCS/含 空格#井号 中文.md"
note() { printf '%s\n' "$*" | tee -a "$RUN_LOG"; }
ok()   { note "PASS  $*"; pass=$((pass + 1)); }
bad()  { note "FAIL  $*"; fail=$((fail + 1)); }

launch() {
  # `open -a` is required: executing the binary directly does not register with
  # LaunchServices, so a later Finder open has nothing to deliver to.
  open -a "$APP" --env "INKPOINT_DATA_ROOT=$DATA" --env "INKPOINT_OPEN_INGRESS_LOG=$INGRESS" "$@"
}

# The app appends to the ingress log asynchronously, so deleting the file
# between steps races with a write still in flight: the next step then reads a
# stale line and reports a phantom failure. Instead, remember how many lines
# existed before the step and only ever look at lines appended after that.
INGRESS_OFFSET=0

# Number of non-empty lines in a file, or 0 when it does not exist.
#
# `grep -c` prints 0 *and* exits 1 on an empty file, so `grep -c . || echo 0`
# yields two lines and every later `$((...))` fails with a syntax error. Count
# with a command that cannot fail instead.
line_count() {
  [ -f "$1" ] || { printf '0\n'; return 0; }
  awk 'NF { n++ } END { printf "%d\n", n + 0 }' "$1"
}

mark_ingress() {
  INGRESS_OFFSET="$(line_count "$INGRESS")"
}

# Lines appended since the last mark.
new_ingress() {
  [ -f "$INGRESS" ] || return 0
  tail -n "+$((INGRESS_OFFSET + 1))" "$INGRESS" 2>/dev/null
}

# Waits until at least `want` lines have been appended since the mark.
wait_for_ingress() {
  local want="$1" tries=0
  while [ "$tries" -lt 60 ]; do
    if [ "$(new_ingress | awk 'NF { n++ } END { printf "%d\n", n + 0 }')" -ge "$want" ]; then
      return 0
    fi
    sleep 0.5
    tries=$((tries + 1))
  done
  return 1
}

# Counts lines containing `$1` in the ingress log, without the `grep -c` trap of
# printing `0` and exiting 1 on an empty file.
ingress_count() {
  awk -v pat="$1" 'index($0, pat) { n++ } END { printf "%d\n", n + 0 }' "${INGRESS:-/dev/null}" 2>/dev/null
}

# Waits until every delivery recorded so far has been consumed.
#
# Delivery while a request is still queued is a re-open of the same path, and the
# queue deliberately drops those as repeats of the in-flight item (see
# `system_open`'s identity note). A script that fires the next delivery before the
# previous one is handled therefore looks like a delivery failure: A5 re-opens the
# file A4 just delivered, got dropped as a repeat, and left both A5 and A9 waiting
# on a queue that never drained. Real usage does not re-open a file within
# milliseconds, so waiting here is the honest model.
wait_for_queue_drain() {
  local tries=0
  while [ "$tries" -lt 40 ]; do
    local delivered consumed
    delivered="$(ingress_count '"event":"delivered"')"
    consumed="$(ingress_count '"event":"consumed"')"
    [ "${delivered:-0}" -le "${consumed:-0}" ] && return 0
    sleep 0.25
    tries=$((tries + 1))
  done
  return 1
}

# A manifest, not just the directory's mtime. A directory mtime changes when an
# entry is added or removed, so a directory-only check cannot see the failure A0
# exists to prevent: the app falling back to the real root and rewriting an
# existing settings or draft file in place. Listing every file with its size and
# mtime catches both.
snapshot_real() {
  if [ ! -d "$REAL" ]; then
    printf 'absent\n'
    return
  fi
  find "$REAL" -type f 2>/dev/null | LC_ALL=C sort | while IFS= read -r file; do
    printf '%s\t%s\t%s\n' "$file" \
      "$(stat -f %z "$file" 2>/dev/null || echo '?')" \
      "$(stat -f %m "$file" 2>/dev/null || echo '?')"
  done
}
real_before="$(snapshot_real)"

# --- A0: refuse to run when an instance is already up -----------------------
# `open -a ... --env` sets the environment only for a *newly launched* process.
# When the app is already running, `open` prints "was already running and so the
# additional environment variables could not be set." and **still exits 0**. Every
# launch below would then run without INKPOINT_DATA_ROOT, write into the real
# ~/Library/Application Support/md-editor, and the run would otherwise look fine:
# A7 would report the missing variable, but only after five steps had already
# touched real state. Failing here converts silent pollution into a loud, early
# stop. It deliberately does not kill the instance: that app may hold unsaved
# work, and ending it is the operator's decision, not this script's.
existing="$(pgrep -f "Inkpoint GPUI Preview" | head -1)"
if [ -n "$existing" ]; then
  note "FAIL  A0 an instance is already running (pid $existing)"
  note "      open -a --env cannot set INKPOINT_DATA_ROOT for an already-running process,"
  note "      so every step would write to the real data directory. Quit the app and re-run."
  note "log: $RUN_LOG"
  exit 1
fi
ok "A0 no pre-existing instance"

# --- A1: bundle identity -----------------------------------------------------
plist="$APP/Contents/Info.plist"
bin="$APP/Contents/MacOS/inkpoint-gpui"
[ -f "$bin" ] && ok "A1 binary present" || bad "A1 binary missing"
id="$(plutil -extract CFBundleIdentifier raw "$plist" 2>/dev/null)"
[ "$id" = "com.inkpoint.gpui-preview" ] && ok "A1 bundle id $id" || bad "A1 bundle id '$id'"
arch="$(file -b "$bin" | grep -o 'arm64' | head -1)"
[ "$arch" = "arm64" ] && ok "A1 binary is arm64" || bad "A1 binary arch '$arch'"

# --- A2: cold start delivers a file -----------------------------------------
mark_ingress
launch "$DOCS/plain.md" >/dev/null 2>&1
if wait_for_ingress 1; then
  ok "A2 cold start recorded ingress"
  new_ingress | sed -n '1,3p' | sed 's/^/      /'
else
  bad "A2 no ingress recorded on cold start"
fi

# --- A3: second delivery while running --------------------------------------
mark_ingress
launch "$DOCS/plain.md" >/dev/null 2>&1
if wait_for_ingress 1; then
  ok "A3 delivery while running recorded"
else
  bad "A3 no ingress while running"
fi

# --- A4: two files named in one open are both delivered ---------------------
#
# LaunchServices does not guarantee that two files in one `open` arrive as a single
# callback with `urlCount: 2`; it sometimes produces two deliveries of one each.
# Measured: one run reported `urlCount:1` and failed, the next reported `urlCount:2`
# and passed, with no code change between them. The requirement is that both files
# reach the queue, so either shape passes and the shape itself is printed.
mark_ingress
launch "$DOCS/plain.md" "$DOCS/含 空格#井号 中文.md" >/dev/null 2>&1
if wait_for_ingress 1; then
  sleep 2
  delivered="$(new_ingress | grep -c '"event":"delivered"')"
  urls="$(new_ingress | grep -o '"urlCount":[0-9]*' | cut -d: -f2 | paste -sd+ - | bc 2>/dev/null || echo 0)"
  if [ "${urls:-0}" -ge 2 ]; then
    ok "A4 both files delivered (deliveries=$delivered, urls=$urls)"
  else
    bad "A4 expected both files delivered, got deliveries=$delivered urls=${urls:-0}"
  fi
  new_ingress | sed -n '1,6p' | sed 's/^/      /'
else
  bad "A4 no ingress for multi-file delivery"
fi

# --- A5: awkward path ------------------------------------------------------
wait_for_queue_drain || bad "A5 queue did not drain before the next delivery"
mark_ingress
launch "$DOCS/含 空格#井号 中文.md" >/dev/null 2>&1
if wait_for_ingress 1; then
  if new_ingress | grep -q '中文'; then
    ok "A5 path with space, # and CJK delivered intact"
  else
    bad "A5 path mangled in ingress: $(new_ingress | head -1)"
  fi
else
  bad "A5 no ingress for CJK path"
fi

# --- A6: unreadable file ---------------------------------------------------
unreadable="$ROOT/docs/unreadable.md"
printf '# secret\n' > "$unreadable"
chmod 000 "$unreadable"
mark_ingress
launch "$unreadable" >/dev/null 2>&1
sleep 2
if [ -n "$(new_ingress)" ]; then
  ok "A6 unreadable file still produced an ingress record (app decides the message)"
else
  bad "A6 no ingress for unreadable file"
fi
chmod 644 "$unreadable"

# --- A7: the running process actually received the isolated root -----------
# Opening a file read-only writes no state, so an empty root is the correct
# outcome here. What must hold is that the process was launched with the
# override, which is what makes every later write land in the throwaway root.
pid="$(pgrep -f "Inkpoint GPUI Preview" | head -1)"
if [ -n "$pid" ] && ps eww -p "$pid" 2>/dev/null | tr ' ' '\n' | grep -qx "INKPOINT_DATA_ROOT=$DATA"; then
  ok "A7 process $pid launched with INKPOINT_DATA_ROOT=$DATA"
elif [ -z "$pid" ]; then
  bad "A7 no running app process to inspect"
else
  bad "A7 process $pid does not carry INKPOINT_DATA_ROOT=$DATA"
fi

# --- A9: opening from Finder while minimised restores the window -----------
#
# The brief asks for "Finder 打开与置前" and the spec adds the minimised case. G001
# and G002 both deferred this to G004, and until this check existed nothing in the
# suite asserted window state at all: ingress only records delivered/consumed, so a
# document can switch while the window stays in the Dock and every other check still
# passes.
#
# `activate()` in gpui-pre-macos calls makeKeyAndOrderFront without deminiaturize, and
# macOS does not restore a minimised window from the former, so this is expected to
# fail until the dependency is patched. It is a blocking check on purpose: the point is
# that the gap cannot be forgotten again.
minimised() {
  osascript -e 'tell application "System Events" to tell process "Inkpoint GPUI Preview" to get value of attribute "AXMinimized" of window 1' 2>/dev/null | tr -d '\n'
}
window_title() {
  osascript -e 'tell application "System Events" to tell process "Inkpoint GPUI Preview" to get name of every window' 2>/dev/null | tr -d '\n'
}
# Whether the app itself owns the front-most slot. `activate_window` ordering a window
# front is not the same claim: a restored window in a non-frontmost app is still not
# "置前", which is the half of the brief this check exists for.
app_frontmost() {
  lsappinfo info -only name "$(lsappinfo front)" 2>/dev/null | grep -q 'Inkpoint GPUI Preview'
}
# Whether window 1 is the key window (the one receiving keys).
window_key() {
  osascript -e 'tell application "System Events" to tell process "Inkpoint GPUI Preview" to get value of attribute "AXMain" of window 1' 2>/dev/null | tr -d '\n'
}
wait_for_queue_drain || bad "A9 queue did not drain before the minimise check"
mark_ingress
launch "$DOCS/plain.md" >/dev/null 2>&1
sleep 4
osascript -e 'tell application "System Events" to tell process "Inkpoint GPUI Preview" to set value of attribute "AXMinimized" of window 1 to true' >/dev/null 2>&1
sleep 2
if [ "$(minimised)" = "true" ]; then
  launch "$DOCS/含 空格#井号 中文.md" >/dev/null 2>&1
  sleep 5
  title="$(window_title)"
  state="$(minimised)"
  key="$(window_key)"
  front="no"; app_frontmost && front="yes"
  # Four independent claims, because each has failed on its own at some point:
  # restored, frontmost, key window, and the delivered document actually on screen.
  if [ "$state" = "false" ] && [ "$front" = "yes" ] && [ "$key" = "true" ] \
     && [ "${title#*中文}" != "$title" ]; then
    ok "A9 restored, frontmost, key and on the delivered file (minimized=$state front=$front key=$key title=$title)"
  else
    bad "A9 incomplete on Finder open: minimized=$state front=$front key=$key title=$title"
  fi
else
  bad "A9 could not minimise the window to set up the check (AXMinimized=$(minimised))"
fi

# --- A10: consecutive opens from outside ------------------------------------
#
# The spec lists "Finder 连续打开" separately from a single open: two files named one
# after another must both be consumed, in order, and the second must be what is on
# screen with the app frontmost and the window key. This also guards the in-flight
# dedup: it must not mistake a *different* path for a repeat.
wait_for_queue_drain || bad "A10 queue did not drain before the consecutive opens"
mark_ingress
launch "$DOCS/plain.md" >/dev/null 2>&1
sleep 2
launch "$DOCS/含 空格#井号 中文.md" >/dev/null 2>&1
sleep 5
wait_for_queue_drain || true
consumed_paths="$(new_ingress | grep '"event":"consumed"' | sed 's/.*"path":"//; s/"}$//')"
first_path="$(printf '%s\n' "$consumed_paths" | sed -n '1p')"
last_path="$(printf '%s\n' "$consumed_paths" | sed -n '$p')"
title="$(window_title)"; state="$(minimised)"; key="$(window_key)"
front="no"; app_frontmost && front="yes"
if [ "${first_path##*/}" = "plain.md" ] && [ "${last_path#*中文}" != "$last_path" ] \
   && [ "$state" = "false" ] && [ "$front" = "yes" ] && [ "$key" = "true" ] \
   && [ "${title#*中文}" != "$title" ]; then
  ok "A10 consecutive opens consumed in order, second on screen (front=$front key=$key title=$title)"
else
  bad "A10 consecutive opens wrong: first=${first_path##*/} last=${last_path##*/} front=$front key=$key minimized=$state title=$title"
fi

# --- A8: the real data directory was not touched ---------------------------
real_after="$(snapshot_real)"
if [ "$real_before" = "$real_after" ]; then
  ok "A8 real data dir untouched ($(printf '%s' "$real_after" | grep -c . ) file rows identical)"
else
  bad "A8 real data dir changed"
  note "      before: $(printf '%s' "$real_before" | grep -c .) file rows"
  note "      after : $(printf '%s' "$real_after" | grep -c .) file rows"
  note "      first differences:"
  diff <(printf '%s\n' "$real_before") <(printf '%s\n' "$real_after") 2>/dev/null | head -6 | while IFS= read -r line; do
    note "      $line"
  done
fi

note ""
note "----"
note "passed=$pass failed=$fail"
note "log=$RUN_LOG"
[ "$fail" -eq 0 ]
