# syntax=docker/dockerfile:1.7
#
# Builds the Formstr Pages desktop app for each OS from one Linux container image.
#
#   Linux (deb, rpm, AppImage)   --target linux-out    --platform linux/amd64 or linux/arm64
#   Windows x64 (NSIS installer) --target windows-out  --platform linux/amd64   (cross-compiled with cargo-xwin)
#
# macOS can't be built in a container (Apple's SDK and tools only run on macOS): the GitHub workflow builds it on
# a macOS runner, and the Windows MSI on a Windows runner (WiX only runs on Windows).
#
# Installers land on the host with --output, for example:
#   docker buildx build -f docker/desktop.Dockerfile --target linux-out --platform linux/amd64 \
#     --output type=local,dest=release/linux-amd64 .
# or simply: npm run desktop:docker:linux | desktop:docker:linux-arm64 | desktop:docker:windows | desktop:docker:all

ARG NODE_IMAGE=node:24-bookworm-slim
ARG RUST_IMAGE=rust:1-bookworm

FROM ${NODE_IMAGE} AS node

# ---- toolchain: Rust + Node 24 + npm ------------------------------------------------------------
FROM ${RUST_IMAGE} AS base
ENV DEBIAN_FRONTEND=noninteractive \
    CI=true
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
WORKDIR /src

# ---- the web build (the same dist/ the website serves) -------------------------------------------
FROM base AS web
# Dependencies first, so source changes don't reinstall them.
COPY package.json package-lock.json .npmrc ./
COPY scripts/copy-wasm.js scripts/
RUN --mount=type=cache,id=npm-cache,target=/root/.npm npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ---- Linux: deb, rpm and AppImage for the build platform (amd64 or arm64) -----------------------
FROM base AS linux-build
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential pkg-config file patchelf rpm \
      libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev \
      libxdo-dev libssl-dev libdbus-1-dev \
 && rm -rf /var/lib/apt/lists/*
COPY --from=web /src /src
# No FUSE in a container: the AppImage tools unpack themselves instead of mounting.
ENV APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=true
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=pages-tauri-target-linux-${TARGETARCH},target=/src/src-tauri/target \
    npx tauri build --bundles deb,rpm,appimage --config '{"build":{"beforeBuildCommand":""}}' \
 && mkdir -p /out \
 && cp src-tauri/target/release/bundle/deb/*.deb \
       src-tauri/target/release/bundle/rpm/*.rpm \
       src-tauri/target/release/bundle/appimage/*.AppImage /out/

FROM scratch AS linux-out
COPY --from=linux-build /out/ /

# ---- Windows x64: NSIS installer, cross-compiled (Tauri's documented Linux-to-Windows path) -------
FROM base AS windows-build
RUN apt-get update && apt-get install -y --no-install-recommends nsis lld llvm clang \
 && rm -rf /var/lib/apt/lists/* \
 && ln -s "$(ls -d /usr/lib/llvm-*/bin | sort -V | tail -1)" /opt/llvm-bin
# Debian installs clang-cl, lld-link, llvm-rc and llvm-lib only under /usr/lib/llvm-<version>/bin.
ENV PATH=/opt/llvm-bin:$PATH
# Tauri's installer script includes Win\RestartManager.nsh, which bookworm's NSIS (3.08) doesn't ship yet.
RUN inc="$(dirname "$(find /usr/share/nsis -name WinVer.nsh | head -1)")/Win" \
 && mkdir -p "$inc" \
 && curl -fsSL -o "$inc/RestartManager.nsh" https://raw.githubusercontent.com/kichik/nsis/v310/Include/Win/RestartManager.nsh
RUN rustup target add x86_64-pc-windows-msvc
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
    cargo install --locked cargo-xwin
COPY --from=web /src /src
# cargo-xwin downloads the Windows SDK and CRT headers (accepting Microsoft's license for them) into its cache.
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=xwin-cache,target=/root/.cache/cargo-xwin \
    --mount=type=cache,id=pages-tauri-target-windows,target=/src/src-tauri/target \
    npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis \
      --config '{"build":{"beforeBuildCommand":""}}' \
 && mkdir -p /out \
 && cp src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*.exe /out/ \
 && cp src-tauri/target/x86_64-pc-windows-msvc/release/formstr-pages.exe /out/formstr-pages-portable.exe

FROM scratch AS windows-out
COPY --from=windows-build /out/ /

# ---- Rust unit tests (storage, files) on Linux ---------------------------------------------------
FROM linux-build AS rust-test
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
    cargo test --manifest-path src-tauri/Cargo.toml \
 && rm -rf src-tauri/target
