#!/usr/bin/env bash
# OCR a scanned book into one text file per page. Resumable: skips pages already done.
set -u
pdf="$1"; out="$2"; first="${3:-1}"; last="${4:-9999}"
mkdir -p "$out"
pages=$(pdfinfo "$pdf" | awk '/^Pages/{print $2}')
[ "$last" -gt "$pages" ] && last="$pages"
for p in $(seq "$first" "$last"); do
  target="$out/$(printf 'p%03d' "$p").txt"
  [ -s "$target" ] && continue
  tmp=$(mktemp -d)
  pdftoppm -f "$p" -l "$p" -r 200 -png "$pdf" "$tmp/pg" >/dev/null 2>&1
  img=$(ls "$tmp"/pg-*.png 2>/dev/null | head -1)
  if [ -n "$img" ]; then tesseract "$img" - -l eng+ara 2>/dev/null > "$target"; fi
  rm -rf "$tmp"
done
echo "done $pdf pages $first-$last"
