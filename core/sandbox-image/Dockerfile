# The image every task sandbox starts from: the Lunal daemon, the toolchains
# most repos build with and a desktop (off until first opened), installed
# ahead of time so a sandbox is ready the moment it boots. No docs or extras:
# a smaller image starts faster everywhere.
#
# One image for every provider and every machine size: the size is picked when
# a sandbox starts. GitHub builds and publishes it
# (.github/workflows/sandbox-image.yml); Modal, Daytona and Vercel start from it
# as is, and E2B builds its own template from this file
# (src/scripts/build-e2b-template.ts). Single stage: E2B doesn't take
# multi-stage Dockerfiles. Build context: the repo root, for the daemon binary
# (compile it first: pnpm --filter daemon compile:linux-x64).

FROM debian:trixie-slim

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    TZ=UTC

# No docs, man pages or translations: nobody reads them in a sandbox.
RUN printf '%s\n' \
      'path-exclude=/usr/share/doc/*' 'path-include=/usr/share/doc/*/copyright' \
      'path-exclude=/usr/share/man/*' 'path-exclude=/usr/share/info/*' \
      'path-exclude=/usr/share/locale/*' 'path-include=/usr/share/locale/locale.alias' \
      > /etc/dpkg/dpkg.cfg.d/01-slim

# Base system, build tools and the CLI tools agents reach for.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl wget gnupg git git-lfs openssh-client sudo \
      tar gzip xz-utils zip unzip bzip2 \
      build-essential pkg-config \
      procps psmisc lsof less nano vim-tiny file tree \
      ripgrep fd-find jq sqlite3 \
      python3 python3-pip python3-venv python3-dev python-is-python3 \
    && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
    && rm -rf /var/lib/apt/lists/*

# Desktop: KasmVNC (screen and stream in one, from its GitHub release), XFCE
# and Chromium. Installed, not running: the daemon starts it the first time
# someone opens the Desktop view or an agent asks for the screen. Debian, not
# Ubuntu: Ubuntu only ships Chromium as a snap, which can't run in a sandbox.
# FFmpeg's libraries (libav*, libswscale) are what KasmVNC sends H.264 video with.
ARG KASMVNC_VERSION=1.5.2
RUN . /etc/os-release \
    && curl -fsSL -o /tmp/kasmvnc.deb \
      "https://github.com/kasmtech/KasmVNC/releases/download/v${KASMVNC_VERSION}/kasmvncserver_${ID}_${VERSION_CODENAME}_${KASMVNC_VERSION}_$(dpkg --print-architecture).deb" \
    && apt-get update && apt-get install -y --no-install-recommends \
      /tmp/kasmvnc.deb \
      xdotool x11-utils imagemagick \
      xfce4 xfce4-terminal thunar mousepad dbus-x11 adwaita-icon-theme gnome-themes-extra fonts-dejavu-core \
      fonts-liberation fonts-noto-color-emoji \
      chromium \
      libavcodec61 libavformat61 libavutil59 libswscale8 \
    && rm -f /tmp/kasmvnc.deb \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /etc/chromium.d \
    && echo 'export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox --test-type --disable-dev-shm-usage --disable-gpu"' \
      > /etc/chromium.d/lunal

# GitHub CLI, from GitHub's own apt repository.
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/*

# Node.js: the newest 24.x from nodejs.org, without its docs.
ARG NODE_MAJOR=24
RUN ARCH="$(dpkg --print-architecture | sed -e s/amd64/x64/)" \
    && BASE="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x" \
    && TARBALL="$(curl -fsSL "$BASE/SHASUMS256.txt" | grep -o "node-v[0-9.]*-linux-${ARCH}\.tar\.xz" | head -n 1)" \
    && curl -fsSL "$BASE/$TARBALL" | tar -xJ -C /usr/local --strip-components=1 --no-same-owner \
      --exclude='*/share/doc' --exclude='*/share/man' --exclude='*/CHANGELOG.md' --exclude='*/README.md' \
    && node --version

# Package managers: a repo's lockfile decides which one it uses. And Claude
# Code, the first of the coding agents (the others are further down). Its version is named so that raising it rebuilds this layer: unnamed,
# the build cache kept an old one, without the newest models.
ARG CLAUDE_CODE_VERSION=2.1.356
RUN npm install -g --no-fund --no-audit --loglevel=error pnpm yarn "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
    && curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash \
    && curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh \
    && rm -rf /root/.npm /root/.cache /root/.bun /tmp/*

# The sandbox's user, with passwordless sudo, unless the provider already made
# it. E2B runs as `user` in /home/user; the same name everywhere keeps paths
# alike across providers.
RUN (id -u user >/dev/null 2>&1 || useradd --create-home --shell /bin/bash --uid 1000 user) \
    && echo 'user ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/user \
    && chmod 0440 /etc/sudoers.d/user

# Global installs by the user (pnpm add -g, npm i -g) go to their home. PATH
# is spelled out: not every provider expands $PATH in ENV.
ENV PNPM_HOME=/home/user/.local/share/pnpm \
    NPM_CONFIG_PREFIX=/home/user/.npm-global \
    PATH=/home/user/.local/share/pnpm:/home/user/.npm-global/bin:/home/user/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# Debian's /etc/profile sets PATH afresh in every login shell (commands Lunal
# runs, the daemon it starts), dropping the folders above: an agent installed
# with npm i -g wasn't found. Put back, for root too (Modal runs as root).
RUN printf '%s\n' \
      '# Lunal: where global installs go (see the image'"'"'s ENV), after /etc/profile reset PATH.' \
      'for dir in /home/user/.local/bin "${NPM_CONFIG_PREFIX:-/home/user/.npm-global}/bin" "${PNPM_HOME:-/home/user/.local/share/pnpm}"; do' \
      '  case ":$PATH:" in *":$dir:"*) ;; *) PATH="$dir:$PATH" ;; esac' \
      'done' \
      'unset dir' \
      'export PATH' \
      > /etc/profile.d/lunal-path.sh

# The other agents most tasks run with, where an install in the sandbox itself
# would put them: core installs one a sandbox lacks, but that can take minutes.
# They're kept new, so core also looks at when each was installed, a marker in
# ~/.lunal/agents (core/src/agents/install.ts), and updates one over a week old
# before its first run. AGENTS_OF, which the workflow changes twice a week,
# rebuilds this layer before that. Markers for root too (Modal runs as root).
ARG AGENTS_OF=
RUN echo "agents of ${AGENTS_OF:-today}" \
    && npm install -g --no-fund --no-audit --loglevel=error @openai/codex opencode-ai @cursor/sdk \
    && for home in /root /home/user; do \
         mkdir -p "$home/.lunal/agents" && (cd "$home/.lunal/agents" && touch codex opencode cursor) || exit 1; \
       done \
    && chown -R user:user /home/user/.npm-global /home/user/.lunal \
    && rm -rf /root/.npm /root/.cache /tmp/*

# The daemon: core starts it in each sandbox, and it dials back to core. Last,
# so a new daemon changes only this one small layer.
COPY --chmod=0755 daemon/dist/lunal-daemon-linux-x64 /usr/local/bin/lunal-daemon

USER user
WORKDIR /home/user
