#!/bin/bash
# render.sh [folder]: draws the App Store screenshots from slides.html, at 1320 x 2868 and,
# in medium/, at the 1206 x 2622 App Store Connect asks for. Needs Chrome, on a Mac.
set -e
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$here/out}
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
tmp=$(mktemp -d)
mkdir -p "$out/medium"
python3 -m http.server 4712 --bind 127.0.0.1 --directory "$here/../.." >/dev/null 2>&1 &
server=$!
trap 'kill $server; rm -rf "$tmp"' EXIT
sleep 1
shots=()
for n in 1 2 3 4 5 6 7 8 9; do
  "$chrome" --headless=new --hide-scrollbars --force-device-scale-factor=1 --user-data-dir="$tmp/$n" --window-size=1320,2868 \
    --virtual-time-budget=6000 --screenshot="$out/$n.png" "http://127.0.0.1:4712/mobile/app-store/slides.html?n=$n" >/dev/null 2>&1 &
  shots+=($!)
  # Three at a time.
  if ((n % 3 == 0)); then wait "${shots[@]}"; shots=(); fi
done
for n in 1 2 3 4 5 6 7 8 9; do
  sips --resampleHeightWidth 2622 1206 "$out/$n.png" --out "$out/medium/$n.png" >/dev/null
done
