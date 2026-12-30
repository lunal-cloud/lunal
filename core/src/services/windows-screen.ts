import { DESKTOP_PORT } from './desktop-access.js'

/*
 * A Windows sandbox's screen, streamed by Lunal instead of its provider's
 * viewer: as H.264 video, over the same way as the Linux desktop's (see
 * daemon/src/screen). The daemon's own program does it, started a second time
 * in the session someone is signed in to, as commands run outside it and have
 * no desktop. Until it can (ffmpeg still downloading, nobody signed in), the
 * provider's viewer is used. All of it runs in Git Bash.
 */

const FFMPEG_VERSION = '9.1'
const FFMPEG_BUILD = `ffmpeg-${FFMPEG_VERSION}-essentials_build`
/** Of ffmpeg.exe itself. */
const FFMPEG_SHA256 = 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07'

/** Where the header the screen lets in comes from: never in the script itself. */
export const AUTHORIZATION_VAR = 'LUNAL_SCREEN_AUTHORIZATION'

/** The daemon's argument for its screen (daemon/src/screen/main.ts): an older one's program doesn't contain it. */
const SCREEN_ARG = 'lunal-screen-1'

const FOLDER = `SCREEN="$HOME/.lunal/screen"; FFMPEG_READY="$SCREEN/ffmpeg-${FFMPEG_VERSION}.ready"`

/** Of the whole download, which comes in parts, at once: one connection alone can be slow. */
const FFMPEG_ZIP_BYTES = 119_467_219
const PARTS = 4
const PART_BYTES = Math.ceil(FFMPEG_ZIP_BYTES / PARTS)
const RANGES = Array.from({ length: PARTS }, (_, i) => `${i * PART_BYTES}-${Math.min(FFMPEG_ZIP_BYTES, (i + 1) * PART_BYTES) - 1}`)

/**
 * Gets ffmpeg (114 MB to download), once per sandbox. Run through the daemon,
 * once it's connected: what a provider's own command leaves running ends with
 * it. A connection that stalls is made again. How it went is in setup.log,
 * which startScreen passes on.
 */
export const SCREEN_SETUP_TIMEOUT_MS = 10 * 60_000
export const SCREEN_SETUP = String.raw`
unset MSYS2_ARG_CONV_EXCL MSYS_NO_PATHCONV
${FOLDER}
[ -f "$FFMPEG_READY" ] && exit 0
mkdir -p "$SCREEN"
# One at a time: another start's is left to finish while it runs, within the time one gets.
read -r BEGUN PID 2>/dev/null < "$SCREEN/setup.running"
[ -n "$PID" ] && [ $(($(date +%s) - BEGUN)) -lt ${SCREEN_SETUP_TIMEOUT_MS / 1000} ] && kill -0 "$PID" 2>/dev/null && exit 0
echo "$(date +%s) $$" > "$SCREEN/setup.running"
exec > "$SCREEN/setup.log" 2>&1
WORK="$SCREEN/setup.$$"; mkdir -p "$WORK"
trap 'rm -rf "$WORK"' EXIT
part() {
  for TRY in 1 2 3 4 5; do
    curl -fsSL --connect-timeout 10 --speed-limit 20000 --speed-time 10 -r "$2" -o "$WORK/$1.part" "https://github.com/GyanD/codexffmpeg/releases/download/${FFMPEG_VERSION}/${FFMPEG_BUILD}.zip" && return 0
    sleep "$TRY"
  done
  return 1
}
right() { [ "$(sha256sum "$WORK/ffmpeg.exe" 2>/dev/null | cut -c1-64)" = ${FFMPEG_SHA256} ]; }
echo "$(date +%T) downloading"
JOBS=""; I=0
for RANGE in ${RANGES.join(' ')}; do part $I $RANGE & JOBS="$JOBS $!"; I=$((I + 1)); done
for JOB in $JOBS; do wait $JOB || { echo "$(date +%T) download failed"; exit 1; }; done
cat "$WORK"/[0-9].part > "$WORK/ffmpeg.zip"
echo "$(date +%T) unpacking"
/c/Windows/System32/tar.exe -xf "$(cygpath -w "$WORK/ffmpeg.zip")" -C "$(cygpath -w "$WORK")" --strip-components 2 "${FFMPEG_BUILD}/bin/ffmpeg.exe"
right || unzip -oqj "$WORK/ffmpeg.zip" "${FFMPEG_BUILD}/bin/ffmpeg.exe" -d "$WORK"
right || { echo "$(date +%T) not the ffmpeg expected"; exit 1; }
mv -f "$WORK/ffmpeg.exe" "$SCREEN/ffmpeg.exe" && touch "$FFMPEG_READY" && echo "$(date +%T) ready"
`

/** What it's waiting for while ffmpeg downloads. */
export const SCREEN_DOWNLOADING = 'WAIT downloading'

/**
 * Starts the screen unless it's on, and prints READY; WAIT and why when it can't
 * be yet (SCREEN_DOWNLOADING: it will be, by itself). It's a copy of the daemon's program (`daemon`, its path) under its own
 * name, as the daemon's start script ends, and looks for, whatever runs under
 * the daemon's. A new daemon brings a new copy.
 */
export const startScreen = (daemon: string) => String.raw`
unset MSYS2_ARG_CONV_EXCL MSYS_NO_PATHCONV
AUTHORIZATION="$${AUTHORIZATION_VAR}"; unset ${AUTHORIZATION_VAR}
${FOLDER}
up() { [ "$(printf 'Authorization: %s\n' "$AUTHORIZATION" | curl -s -o /dev/null -m 3 -w '%{http_code}' -H @- http://127.0.0.1:${DESKTOP_PORT}/)" = 200 ]; }
# Which program its copy was made from: comparing the two takes a while, at 100 MB each.
VERSION="$(stat -c '%s %Y' "${daemon}")"; read -r COPIED 2>/dev/null < "$SCREEN/lunal-screen.version"
SAME=0; [ -n "$VERSION" ] && [ "$COPIED" = "$VERSION" ] && [ -f "$SCREEN/lunal-screen.exe" ] && SAME=1
[ $SAME = 1 ] && up && { echo READY; exit 0; }
grep -qa ${SCREEN_ARG} "${daemon}" || { echo "WAIT the daemon is too old for it"; exit 0; }
[ -f "$FFMPEG_READY" ] || { echo "${SCREEN_DOWNLOADING}: $(du -sk "$SCREEN" | cut -f1) KB so far; $(tail -n 4 "$SCREEN/setup.log" 2>/dev/null | tr '\n' ' ')"; exit 0; }
taskkill //F //T //IM lunal-screen.exe >/dev/null 2>&1 && sleep 0.5
[ $SAME = 1 ] || { cp -f "${daemon}" "$SCREEN/lunal-screen.exe" && echo "$VERSION" > "$SCREEN/lunal-screen.version"; } || { echo "WAIT its program is in use"; exit 0; }
printf '%s' "$AUTHORIZATION" > "$SCREEN/authorization"
# A task runs in the signed-in session. As an administrator, so it can also click in windows that run as one.
SCREEN_FOLDER="$(cygpath -w "$SCREEN")" powershell -NoProfile -Command '
$folder = $env:SCREEN_FOLDER; $q = [char]39
$run = "& $q$folder\lunal-screen.exe$q ${SCREEN_ARG} $q$folder$q ${DESKTOP_PORT} *> $q$folder\screen.log$q"
$action = New-ScheduledTaskAction -Execute powershell.exe -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command $run"
$user = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -Priority 4 -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -Force -TaskName LunalScreen -Action $action -Principal $user -Settings $settings
Start-ScheduledTask LunalScreen' >/dev/null 2>&1
for i in $(seq 32); do up && { echo READY; exit 0; }; sleep 0.25; done
# PowerShell writes it as UTF-16.
echo "WAIT it didn't start: $(tr -d '\000\r' < "$SCREEN/screen.log" 2>/dev/null | tail -c 500 | tr '\n' ' ')"
`

/** Turns it off, for every viewer. */
export const STOP_SCREEN = `unset MSYS2_ARG_CONV_EXCL MSYS_NO_PATHCONV
taskkill //F //T //IM lunal-screen.exe >/dev/null 2>&1
exit 0`
