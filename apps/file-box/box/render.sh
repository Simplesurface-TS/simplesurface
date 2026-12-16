#!/bin/sh
# render.sh <file> <outdir>: soffice -> PDF, then pdftoppm -> <outdir>/page-N.png (long side <= 1024px).
# For the slide maker's visual check (the pptx hook); not used by the Excel checks.
set -eu
SRC="$1"
OUT="$2"
TMP="$(mktemp -d)"
mkdir -p "$OUT"
python3 -I -c "import sys; sys.path.insert(0,'/opt/box'); import lo; print(lo.convert(sys.argv[1], 'pdf', sys.argv[2]))" "$SRC" "$TMP" > "$TMP/path.txt"
PDF="$(cat "$TMP/path.txt")"
cp "$PDF" "$OUT/rendered.pdf"
pdftoppm -png -r 80 -scale-to 1024 "$PDF" "$TMP/page"
n=0
for f in $(ls "$TMP"/page-*.png | sort -V); do
  n=$((n+1)); mv "$f" "$OUT/page-$n.png"
done
rm -rf "$TMP"
echo "{\"pdf\": \"$OUT/rendered.pdf\", \"pages\": $n}"
