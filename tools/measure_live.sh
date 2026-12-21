#!/bin/bash
# Measures the live Sentra pages the way he feels them: after an idle minute the first
# hit pays for the cold serverless invocation and a sleeping Neon compute.
# Prints TTFB and total for each page, cold then warm.
BASE="https://study-lockdown.vercel.app"
COOKIE=$(cat /tmp/sl-cookie)
PAGES="/ /today /curriculum /files /report /coursemap /settings /stats /allowlists /apps /agent"
IDLE="${IDLE:-65}"

measure() {
  local path="$1" label="$2"
  curl -s -o /dev/null -b "$COOKIE" \
    -w "$label $path ttfb=%{time_starttransfer}s total=%{time_total}s size=%{size_download}B code=%{http_code}\n" \
    "$BASE$path"
}

echo "== cold pass (after ${IDLE}s idle) =="
sleep "$IDLE"
for p in $PAGES; do measure "$p" cold; done

echo "== warm pass (immediately after) =="
for p in $PAGES; do measure "$p" warm; done
