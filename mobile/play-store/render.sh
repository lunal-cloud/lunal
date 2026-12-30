#!/bin/bash
# render.sh [folder]: draws Google Play's pictures: the eight phone screenshots (1080 x 1920,
# from ../app-store/slides.html), the feature graphic and the icon. Needs Chrome, on a Mac.
set -e
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$here/out}
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
tmp=$(mktemp -d)
mkdir -p "$out"
python3 -m http.server 4713 --bind 127.0.0.1 --directory "$here/../.." >/dev/null 2>&1 &
server=$!
trap 'kill $server; rm -rf "$tmp"' EXIT
sleep 1
# shot NAME WIDTH,HEIGHT PAGE
shot() {
  "$chrome" --headless=new --hide-scrollbars --force-device-scale-factor=1 --user-data-dir="$tmp/$1" --window-size="$2" \
    --virtual-time-budget=6000 --screenshot="$out/$1.png" "http://127.0.0.1:4713/mobile/$3" >/dev/null 2>&1
}
shots=()
for n in 1 2 3 4 5 6 7 8; do
  shot "$n" 1320,2347 "app-store/slides.html?store=play&n=$n" &
  shots+=($!)
  # Three at a time.
  if ((n % 3 == 0)); then wait "${shots[@]}"; shots=(); fi
done
shot feature 1024,500 play-store/feature.html &
wait "${shots[@]}" $!
for n in 1 2 3 4 5 6 7 8; do sips --resampleHeightWidth 1920 1080 "$out/$n.png" >/dev/null; done
sips --resampleHeightWidth 512 512 "$here/../assets/images/icon.png" --out "$out/icon.png" >/dev/null
