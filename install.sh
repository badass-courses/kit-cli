#!/usr/bin/env bash
set -euo pipefail

REPO="badass-courses/kit-cli"
INSTALL_DIR="${INSTALL_DIR:-$HOME/.local/bin}"
VERSION="${KIT_CLI_VERSION:-latest}"

usage() {
  cat <<'EOF'
Install kit-cli from GitHub Releases.

Usage:
  curl -fsSL https://raw.githubusercontent.com/badass-courses/kit-cli/main/install.sh | bash

Options via env:
  INSTALL_DIR=/usr/local/bin   Install directory. Default: ~/.local/bin
  KIT_CLI_VERSION=v0.2.3       Release tag. Default: latest
EOF
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi

fail() {
  echo "error: $1" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || fail "required command not found: $1"
}

need curl
need uname

if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256; }
else
  fail "sha256sum or shasum is required to verify the download; nothing was installed"
fi

os="$(uname -s | tr '[:upper:]' '[:lower:]')"
arch="$(uname -m)"

case "$os" in
  darwin) os="darwin" ;;
  linux) os="linux" ;;
  *) echo "error: unsupported OS: $os" >&2; exit 1 ;;
esac

case "$arch" in
  x86_64|amd64) arch="x64" ;;
  arm64|aarch64) arch="arm64" ;;
  *) echo "error: unsupported architecture: $arch" >&2; exit 1 ;;
esac

asset="kit-${os}-${arch}"
releases="https://github.com/${REPO}/releases"

# Resolve "latest" to a tag once, so both files come from the same release.
if [[ "$VERSION" == "latest" ]]; then
  latest_url="$(curl -fsSL -o /dev/null -w '%{url_effective}' "${releases}/latest")" ||
    fail "could not look up the latest release; nothing was installed"
  VERSION="${latest_url##*/releases/tag/}"
  if [[ "$VERSION" == "$latest_url" || ! "$VERSION" =~ ^[A-Za-z0-9._-]+$ ]]; then
    fail "could not read a release tag from ${latest_url}; nothing was installed"
  fi
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Installing kit-cli ${VERSION} (${os}/${arch}) to ${INSTALL_DIR}"

curl -fsSL "${releases}/download/${VERSION}/SHA256SUMS" -o "$tmp/SHA256SUMS" ||
  fail "could not download SHA256SUMS for ${VERSION}; nothing was installed"

# Lines look like "<hash>  release/kit-linux-x64"; the "release/" is optional.
expected=""
matches=0
while read -r hash name || [[ -n "$hash" ]]; do
  if [[ "${name#release/}" == "$asset" ]]; then
    expected="$hash"
    matches=$((matches + 1))
  fi
done < "$tmp/SHA256SUMS"

if [[ "$matches" -ne 1 ]]; then
  fail "expected one SHA256SUMS line for ${asset} in ${VERSION}, found ${matches}; nothing was installed"
fi
if [[ ! "$expected" =~ ^[0-9a-f]{64}$ ]]; then
  fail "the SHA256SUMS line for ${asset} in ${VERSION} is not a SHA-256 hash; nothing was installed"
fi

curl -fL "${releases}/download/${VERSION}/${asset}" -o "$tmp/kit" ||
  fail "could not download ${asset} ${VERSION}; nothing was installed"

actual="$(sha256 < "$tmp/kit")" || fail "could not hash ${asset}; nothing was installed"
actual="${actual%% *}"
if [[ "$actual" != "$expected" ]]; then
  fail "checksum mismatch for ${asset} ${VERSION} (expected ${expected}, got ${actual}); nothing was installed"
fi

chmod +x "$tmp/kit"
mkdir -p "$INSTALL_DIR"
mv "$tmp/kit" "${INSTALL_DIR}/kit"
ln -sf "${INSTALL_DIR}/kit" "${INSTALL_DIR}/kit-cli"

echo "Installed: ${INSTALL_DIR}/kit"
if ! command -v kit >/dev/null 2>&1; then
  echo "Heads up: ${INSTALL_DIR} is not on PATH. Add this to your shell profile:" >&2
  echo "  export PATH=\"${INSTALL_DIR}:\$PATH\"" >&2
fi
