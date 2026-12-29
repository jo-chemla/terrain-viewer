#!/usr/bin/env bash
# One desktop bundle, as the GitHub workflow runs it: regenerate the
# Electrobun config for the chosen docs mode, build, add the portable zip
# (Windows, Linux), then move the distributables into out/ renamed as
#   TerrainViewer-<variant>-v<YYYY.MM.DD>-<Setup|Portable>-<platform>.<ext>
# e.g. TerrainViewer-light-online-docs-v2026.10.02-Portable-win-x64.zip. Called twice per
# platform: `ci-bundle.sh bundled with-offline-docs` and
# `ci-bundle.sh online light-online-docs`. Run from desktop/.
#
#   docs     bundled | online   (gen-config.mjs --docs=)
#   variant  the last part of every output name
set -euo pipefail
docs="$1"; variant="$2"

rm -rf build artifacts
# The local tile service (Settings > Desktop: local tile service): Node, the
# service and its node_modules with this platform's sharp, the folder the
# QGIS plugin's bundled zips carry. Staged once per job (both variants ship
# it); needs tile-server installed and built (desktop.yml does it).
if [ ! -f tile-service/server.mjs ]; then
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) target=macos-arm64 ;;
    Darwin-*) target=macos-x64 ;;
    Linux-*) target=linux-x64 ;;
    *) target=windows-x64 ;;
  esac
  py=$(command -v python3 || command -v python)
  "$py" ../qgis-plugin/make_zip.py --server-dir "$target" tile-service
fi
# The full build carries OpenCities' landmark models (dist/landmarks/, 29 MB),
# served to the page by the main process; the light one reads the website.
node gen-config.mjs --docs="$docs" --tile-service=required --landmarks=required

if [ "$(uname -s)" != "Darwin" ] && [ "$(uname -s)" != "Linux" ] && [ -z "${COTTONTAIL_NAMED:-}" ]; then
  # cottontail.exe (the Bun-compatible runtime that owns the window) ships
  # with an empty version resource, so Windows names the process, the
  # taskbar tooltip and a pinned icon "cottontail". Stamp the devkit copy
  # Hutch bundles, once per job (both variants build from it); rcedit comes
  # from npm. Harmless if the exe is not found.
  exe=$(find "$USERPROFILE/.hutch/releases/cottontail" -iname cottontail.exe 2>/dev/null | head -n 1 || true)
  if [ -n "$exe" ]; then
    # The npm package has no CLI entry, but ships rcedit-x64.exe; a file
    # version is set too, or Windows reports the strings as empty.
    ico="$PWD/icons/icon.ico"
    ver="${BUILD_VERSION:-$(date -u +%Y.%-m.%-d)}"
    tmp=$(mktemp -d)
    ( cd "$tmp" && npm init -y >/dev/null 2>&1 && npm i --no-save --silent rcedit@5 >/dev/null 2>&1       && "$tmp/node_modules/rcedit/bin/rcedit-x64.exe" "$exe" --set-file-version "$ver" --set-product-version "$ver" --set-version-string FileDescription "Terrain Viewer" --set-version-string ProductName "Terrain Viewer" --set-version-string CompanyName "Iconem" --set-icon "$ico"       && echo "named: $exe ($ver)" ) || echo "rcedit failed (continuing)"
  fi
  export COTTONTAIL_NAMED=1
fi

hutch electrobun build --env=stable

# Hutch names the build folder stable-<platform>: win-x64, macos-arm64, linux-x64.
builddir=$(ls -d build/stable-* | head -n 1)
platform=${builddir#build/stable-}

if [ "$(uname -s)" = "Darwin" ]; then
  # No Apple developer certificate, so no real signature or notarization.
  # An app with NO signature that carries the download quarantine flag is
  # refused as "damaged" on recent macOS, with no way through but
  # `xattr -cr`. An ad-hoc signature (identity "-", no certificate) turns
  # that into "unidentified developer", which System Settings > Privacy &
  # Security > Open Anyway lets through. Hutch has already written the
  # dmg by now, so the signed .app is repacked into a fresh one.
  # Electrobun's own signature is broken: its binaries are only
  # linker-signed and `codesign --verify` reports "code has no resources
  # but signature indicates they must be present" (3DTiled CI, 2026-11-24).
  # The updater feed is left as Hutch wrote it, on purpose: this .app is
  # Electrobun's self-extractor (Contents/MacOS/launcher and the payload
  # Resources/<hash>.tar.zst), which unpacks the payload over itself on
  # first launch. The feed (stable-macos-arm64-update.json, the .tar.zst,
  # the checksum json) is that same payload, and the hash the updater
  # compares is the one in the payload's Resources/version.json, written
  # at build time: signing the wrapper changes neither.
  app=$(find "$builddir" -maxdepth 1 -name "*.app" | head -n 1)
  codesign --force --deep --sign - "$app"
  # standalone (not `verify && echo`), so set -e stops the bundle when it fails
  codesign --verify --deep --strict "$app"
  echo "ad-hoc signed: $app"
  # The .pkg: double-clicked, macOS blocks the package once (System
  # Settings > Privacy & Security > Open Anyway), and what Installer
  # writes carries no download quarantine, so the installed app opens like
  # any other; a drag from the dmg keeps the quarantine and needs
  # `xattr -cr`. Not relocatable: otherwise Installer updates whichever
  # copy of the bundle id it finds (in Downloads, on a mounted dmg) instead
  # of /Applications. desktop.yml installs a quarantined copy on the runner
  # and checks the installed app carries no quarantine.
  bundle_id=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$app/Contents/Info.plist")
  pkgroot=$(mktemp -d)
  cp -R "$app" "$pkgroot/"
  pkgbuild --analyze --root "$pkgroot" component.plist
  plutil -replace 0.BundleIsRelocatable -bool NO component.plist
  pkgbuild --root "$pkgroot" --component-plist component.plist --install-location /Applications \
    --identifier "$bundle_id.pkg" --version "${BUILD_VERSION:-$(date -u +%Y.%-m.%-d)}" artifacts/Installer.pkg
  rm -rf "$pkgroot" component.plist
  rm -f artifacts/*.dmg
  # The drag-to-install window: the app, a link to /Applications and an
  # arrow between them, laid out by dmgbuild (dmg-settings.py), which
  # writes the Finder layout without Finder. In a venv: the runner's
  # Homebrew Python refuses a global pip install (PEP 668).
  dmg="artifacts/TerrainViewer.dmg"
  made=""
  if [ ! -x .dmgvenv/bin/dmgbuild ]; then
    python3 -m venv .dmgvenv && .dmgvenv/bin/pip install --quiet --disable-pip-version-check "dmgbuild>=1.6,<2" || echo "dmgbuild could not be installed"
  fi
  if [ -x .dmgvenv/bin/dmgbuild ]; then
    for bg in arrow none; do
      if .dmgvenv/bin/dmgbuild -s dmg-settings.py -D app="$app" -D background="$bg" "Terrain Viewer" "$dmg"; then made=1; echo "dmg laid out by dmgbuild (background: $bg)"; break; fi
      echo "dmgbuild failed (background: $bg)"
    done
  fi
  if [ -z "$made" ]; then
    # Without dmgbuild: the same two items (the app and the Applications
    # link), in Finder's default layout. hdiutil right after Hutch's own
    # dmg step failed once on the runner with no message (the second
    # variant of the run), and with "Resource busy" on 3DTiled's runners
    # (2026-11-23): give it a few tries.
    stage=$(mktemp -d)
    cp -R "$app" "$stage/"
    ln -s /Applications "$stage/Applications"
    for attempt in 1 2 3 4 5; do
      if hdiutil create -volname "Terrain Viewer" -srcfolder "$stage" -ov -format UDZO "$dmg"; then break; fi
      [ "$attempt" = 5 ] && exit 1
      echo "hdiutil failed (attempt $attempt), retrying"; sleep 10
    done
    rm -rf "$stage"
  fi
else
  # A true portable build. What Hutch leaves in build/<channel>/TerrainViewer
  # is NOT the app: its bin/launcher.exe is the self-extracting installer
  # stub and Resources/ holds the real app as one .tar.zst, which the stub
  # unpacks into %LOCALAPPDATA% (~/.local/share on Linux) on first run.
  # Running that stub from a zip viewer, or anywhere without its payload,
  # fails with "the installer package is incomplete". Unpacking the
  # payload here gives the installed layout (bin/launcher.exe, cottontail,
  # Resources/main.js...), which runs from any folder: verified on Windows
  # 2026-10-01 from C:\tmp. The launcher must stay in bin/ (it finds
  # Resources through ../Resources), so a one-line starter sits at the top.
  stub=$(ls -d "$builddir"/TerrainViewer* | head -n 1)
  payload=$(ls "$stub"/Resources/*.tar.zst | head -n 1)
  rm -rf portable && mkdir -p portable
  python3 -m pip install --quiet --disable-pip-version-check zstandard
  python3 - "$payload" portable <<'PY'
import sys, io, tarfile, zstandard
src, dest = sys.argv[1], sys.argv[2]
with open(src, "rb") as f:
    data = zstandard.ZstdDecompressor().stream_reader(f).read()
tar = tarfile.open(fileobj=io.BytesIO(data))
try:
    tar.extractall(dest, filter="fully_trusted")   # Python 3.12+: keep modes as shipped
except TypeError:
    tar.extractall(dest)
PY
  app=$(ls -d portable/* | head -n 1)
  if [ "$(uname -s)" = "Linux" ]; then
    chmod +x "$app"/bin/* 2>/dev/null || true
    printf '#!/bin/sh\ncd "$(dirname "$0")" && exec bin/launcher "$@"\n' > "$app/terrain-viewer"
    chmod +x "$app/terrain-viewer"
  else
    printf '@echo off\r\nstart "" "%%~dp0bin\\launcher.exe" %%*\r\n' > "$app/Terrain Viewer.cmd"
  fi
  printf 'Terrain Viewer, portable: no installation. Start it with "Terrain Viewer.cmd" (Windows) or ./terrain-viewer (Linux); the program itself is bin/launcher.\nUnzip the whole folder first: starting it from inside the zip viewer runs it without its files.\nhttps://terrain-viewer.iconem.com/docs/features/advanced/desktop/\n' > "$app/README.txt"
  out="$PWD/artifacts/portable.zip"
  ( cd "$(dirname "$app")"
    if command -v zip >/dev/null; then zip -qr "$out" "$(basename "$app")"; else 7z a -tzip -bso0 "$out" "$(basename "$app")"; fi )
  # The installer winget uses (installer.iss), for the full build only: the
  # light one has no winget package and would cost a few more Actions minutes.
  if [ "$(uname -s)" != "Linux" ] && [ "$docs" = "bundled" ]; then
    iscc="/c/Program Files (x86)/Inno Setup 6/ISCC.exe"
    [ -x "$iscc" ] || choco install innosetup --no-progress -y >/dev/null || true
    if [ -x "$iscc" ]; then
      TV_VERSION="${BUILD_VERSION:-$(date -u +%Y.%-m.%-d)}" TV_APP_DIR="$(cygpath -w "$PWD/$app")" TV_OUTPUT_NAME=Installer "$iscc" //Qp installer.iss || echo "Inno Setup failed: no installer in this build"
    else
      echo "Inno Setup not found: no installer in this build"
    fi
  fi
fi

if [ "$(uname -s)" != "Darwin" ] && [ "$(uname -s)" != "Linux" ]; then
  # One self-contained Setup.exe instead of Hutch's zip (Setup.exe plus a
  # hidden .installer folder, which fails when the exe is run on its own).
  # Hutch only concatenates the payload into the executable on Linux, but
  # the extractor looks for the same embedded layout on Windows when no
  # adjacent payload exists (package/src/extractor/main.zig):
  #   exe ++ "ELECTROBUN_METADATA_V1" ++ metadata.json ++ "ELECTROBUN_ARCHIVE_V1" ++ archive
  # Verified 2026-10-01: the result installs and launches. Delta patches do
  # not apply to an embedded install; the updater then downloads the full
  # bundle, which is what generatePatch: false makes it do anyway.
  # Named after app.name ("Terrain Viewer-Setup.exe", "Terrain Viewer
  # Light-Setup.exe"): found by glob, not spelled out, since a renamed
  # variant once silently fell back to the zip.
  setup=$(ls "$builddir"/*-Setup.exe 2>/dev/null | head -n 1)
  setup="${setup%.exe}"
  if [ -n "$setup" ] && [ -f "$setup.exe" ] && [ -f "$setup.metadata.json" ] && [ -f "$setup.tar.zst" ]; then
    rm -f artifacts/*-Setup.zip
    { cat "$setup.exe"; printf 'ELECTROBUN_METADATA_V1'; cat "$setup.metadata.json"; printf 'ELECTROBUN_ARCHIVE_V1'; cat "$setup.tar.zst"; } > artifacts/Setup.exe
  fi
fi

# Asset names: TerrainViewer-<variant>-v<YYYY.MM.DD>-<Setup|Portable>-<platform>.<ext>
stamp="v$(date -u +%Y.%m.%d)"
mkdir -p out
for f in artifacts/*; do
  name=$(basename "$f")
  case "$name" in
    *.tar.zst|*update.json|*update-v2.json)
      # The updater feed: names must stay exactly as Hutch wrote them
      # (stable-<platform>-update.json points at the .tar.zst by name). The
      # full build's feed goes to the desktop-latest release, the light
      # build's to desktop-latest-light (gen-config.mjs): kept apart here
      # so the workflow can upload each to its release.
      # Hutch 0.29 also writes stable-<platform>-update-v2.json (the same plus
      # the tar's checksum), which Electrobun 2.0.6 and later read; 2.0.2, the
      # pin, reads update.json.
      if [ "$docs" = "bundled" ]; then mv "$f" "out/$name"; else mkdir -p out/light-feed; mv "$f" "out/light-feed/$name"; fi
      continue ;;
    portable.zip) kind=Portable; ext=zip ;;
    Setup.exe)    kind=Setup; ext=exe ;;
    Installer.exe) kind=Installer; ext=exe ;;
    Installer.pkg) kind=Installer; ext=pkg ;;   # the macOS package (installs into /Applications)
    *.tar.gz)     kind=Setup; ext=tar.gz ;;
    *.dmg)        kind=Setup; ext=dmg ;;   # the macOS installer image
    *)            kind=Setup; ext=${name##*.} ;;
  esac
  mv "$f" "out/TerrainViewer-${variant}-${stamp}-${kind}-${platform}.${ext}"
done
ls -la out
