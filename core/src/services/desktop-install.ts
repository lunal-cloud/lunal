/*
 * What the sandbox desktop needs installed. Kept apart from the service so the
 * template build script can use it without the server's configuration.
 */

/** Where the desktop keeps its pids, logs and browser profile. */
export const DESKTOP_DIR = '/tmp/lunal-desktop'
const DIR = DESKTOP_DIR
export const KASMVNC_VERSION = '1.5.2'
/** KasmVNC builds exist for these; it comes from its GitHub release. */
const SUPPORTED_SYSTEMS = 'debian:bookworm debian:trixie ubuntu:jammy ubuntu:noble'
/** XFCE: a complete but light desktop, the usual choice for cloud desktops. */
const PACKAGES = [
  'xdotool x11-utils imagemagick',
  'xfce4 xfce4-terminal thunar mousepad dbus-x11 adwaita-icon-theme gnome-themes-extra fonts-dejavu-core',
  'chromium',
].join(' ')

/**
 * FFmpeg's libraries, which KasmVNC loads to send the screen as H.264 video.
 * Named by version, so by system. Without them it sends images.
 */
const VIDEO_LIBRARIES = `case "$VERSION_CODENAME" in
        trixie) video="libavcodec61 libavformat61 libavutil59 libswscale8";;
        bookworm) video="libavcodec59 libavformat59 libavutil57 libswscale6";;
        noble) video="libavcodec60 libavformat60 libavutil58 libswscale7";;
        jammy) video="libavcodec58 libavformat58 libavutil56 libswscale5";;
      esac`

/**
 * Installs whatever's missing: KasmVNC (from its GitHub release) and the desktop's
 * packages. Run on first start, or ahead of time when building a sandbox template.
 * A desktop that's there without the video libraries is left as it is: it works.
 * One at a time: an install can outlive the server that asked for it, so another
 * start waits for it, then finds everything there. The system's own (its updates
 * at boot) are waited for too.
 */
export const installCommand = () => `
D=${DIR}; mkdir -p $D
SUDO=""; [ "$(id -u)" = 0 ] || SUDO="sudo -n"
has_kasm() { Xvnc -version 2>&1 | grep -q KasmVNC; }
# What it starts doesn't keep our lock. Unpacking doesn't wait for the disk after each file, and leaves
# out manuals and other languages: most of the time an install takes on a sandbox's disk.
apt() {
  $SUDO apt-get -o DPkg::Lock::Timeout=200 -o Acquire::Languages=none -o Dpkg::Options::=--force-unsafe-io \\
    -o 'Dpkg::Options::=--path-exclude=/usr/share/man/*' -o 'Dpkg::Options::=--path-exclude=/usr/share/doc/*' \\
    -o 'Dpkg::Options::=--path-exclude=/usr/share/locale/*' "$@" 9>&-
}
is_missing() {
  for tool in kasmvncpasswd xfce4-session xfce4-panel xfce4-terminal thunar mousepad dbus-launch xdotool chromium import xdpyinfo; do
    command -v $tool >/dev/null 2>&1 || return 0
  done
  has_kasm && [ -d /usr/share/themes/Adwaita-dark ] && return 1
  return 0
}
if is_missing; then (
  flock -w 240 9 || { echo "The desktop is still being installed. Try again in a minute." >&2; exit 1; }
  hash -r; is_missing || exit 0
  . /etc/os-release
  case " ${SUPPORTED_SYSTEMS} " in *" $ID:\${VERSION_CODENAME:-} "*) ;; *)
    echo "The desktop needs Debian 12 or 13, or Ubuntu 22.04 or 24.04; this sandbox runs \${PRETTY_NAME:-another system}." >&2; exit 127;;
  esac
  export DEBIAN_FRONTEND=noninteractive
  (
    # KasmVNC downloads while the package lists do.
    deb=""; fetching=""
    url="https://github.com/kasmtech/KasmVNC/releases/download/v${KASMVNC_VERSION}/kasmvncserver_\${ID}_\${VERSION_CODENAME}_${KASMVNC_VERSION}_$(dpkg --print-architecture).deb"
    fetch() { curl -fsSL --retry 2 -o $D/kasmvnc.deb "$url" 9>&-; }
    if ! has_kasm; then
      deb=$D/kasmvnc.deb
      if command -v curl >/dev/null 2>&1; then fetch & fetching=$!; fi
    fi
    # Its lock is one apt doesn't wait for by itself.
    tries=0
    until apt update -qq; do
      tries=$((tries + 1))
      [ $tries -lt 60 ] && tail -n 3 $D/install.log | grep -q 'Could not get lock' || exit 1
      sleep 2
    done
    if [ -n "$deb" ] && ! { [ -n "$fetching" ] && wait $fetching; }; then
      command -v curl >/dev/null 2>&1 || apt install -y -qq --no-install-recommends curl ca-certificates || exit 1
      fetch || exit 1
    fi
    ${VIDEO_LIBRARIES}
    # All at once; without the video libraries when it's them that can't be had. What's there stays as it is: a newer browser alone is 120 MB.
    set -- install -y -qq --no-install-recommends --no-upgrade $deb ${PACKAGES}
    apt "$@" $video || apt "$@"
  ) > $D/install.log 2>&1 || { echo "Installing the desktop failed: $(tail -c 400 $D/install.log)" >&2; exit 1; }
  rm -f $D/kasmvnc.deb
) 9> $D/install.lock || exit $?; fi
`
