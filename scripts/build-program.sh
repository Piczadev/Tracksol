#!/usr/bin/env bash
# Build piczasol for Agave 4.x localnet (SIMD-0500: only SBPF v3 deployable).
#
# Why: project rust-toolchain.toml forces host rustc 1.89.0, which breaks the
# platform-tools sbpfv3 sysroot. We temporarily move it aside during SBF build.
#
# Also builds an SBPF v0 copy for LiteSVM unit tests (LiteSVM 0.10 rejects v3
# ELF load with InvalidAccountData).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

TOOLCHAIN_FILE="$ROOT/rust-toolchain.toml"
BACKUP="$ROOT/rust-toolchain.toml.bak.sbf"
DEPLOY_DIR="$ROOT/target/deploy"
TMP_V0="$ROOT/target/deploy-litesvm-tmp"

restore() {
  if [[ -f "$BACKUP" ]]; then
    mv -f "$BACKUP" "$TOOLCHAIN_FILE"
  fi
  rm -rf "$TMP_V0"
}
trap restore EXIT

if [[ -f "$TOOLCHAIN_FILE" ]]; then
  mv -f "$TOOLCHAIN_FILE" "$BACKUP"
fi

mkdir -p "$DEPLOY_DIR"

echo "==> cargo-build-sbf --arch v3 (localnet deploy / Agave 4.x)"
cargo-build-sbf \
  --manifest-path programs/piczasol/Cargo.toml \
  --arch v3 \
  --sbf-out-dir "$DEPLOY_DIR"

echo "==> Built target/deploy/piczasol.so (SBPF v3)"
ls -la "$DEPLOY_DIR/piczasol.so"

echo "==> cargo-build-sbf --arch v0 (LiteSVM tests)"
mkdir -p "$TMP_V0"
cargo-build-sbf \
  --manifest-path programs/piczasol/Cargo.toml \
  --arch v0 \
  --sbf-out-dir "$TMP_V0"
cp -f "$TMP_V0/piczasol.so" "$DEPLOY_DIR/piczasol-litesvm.so"
echo "==> Built target/deploy/piczasol-litesvm.so (SBPF v0)"
ls -la "$DEPLOY_DIR/piczasol-litesvm.so"

if command -v anchor >/dev/null 2>&1; then
  echo "==> Generating IDL + TS types"
  mkdir -p target/idl target/types
  # Keep toolchain aside so host rustc does not fight platform-tools during tests
  if [[ -f "$BACKUP" ]]; then
    : # already moved
  elif [[ -f "$TOOLCHAIN_FILE" ]]; then
    mv -f "$TOOLCHAIN_FILE" "$BACKUP"
  fi
  anchor idl build -p piczasol \
    -o target/idl/piczasol.json \
    -t target/types/piczasol.ts || {
      echo "warn: idl build failed — run manually:"
      echo "  anchor idl build -p piczasol -o target/idl/piczasol.json -t target/types/piczasol.ts"
    }
fi

echo ""
echo "Deploy (v3):"
echo "  yarn program:deploy"
echo "  # or: solana program deploy target/deploy/piczasol.so \\"
echo "  #      --program-id target/deploy/piczasol-keypair.json --url localhost"
echo ""
echo "Tests (need litesvm .so first):"
echo "  yarn program:build && cargo test -p piczasol"
