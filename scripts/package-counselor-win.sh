#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../counselor-desktop"
export PATH="$HOME/.cargo/bin:$PATH"
target=x86_64-pc-windows-msvc
version="$(sed -n 's/^version = "\(.*\)"$/\1/p' Cargo.toml)"
out="$PWD/../counselor/desktop-dist"
mkdir -p "$out"
cp ../docs/counselor-model-template.md "$out/模型配置模板.md"
cargo xwin build --locked --release --target "$target" -j "${CARGO_BUILD_JOBS:-6}"
exe="$out/Alongside-Counselor-$version.exe"
cp "target/$target/release/alongside-counselor.exe" "$exe"
makensis -V2 -DVERSION="$version" -DOUTPUT="$out/Alongside-Counselor-Setup-$version.exe" -DBINARY="$exe" installer.nsi
(cd "$out" && sha256sum Alongside-Counselor-*.exe | tee SHA256SUMS.txt)
