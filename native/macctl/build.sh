#!/usr/bin/env bash
# Builds the macctl helper with the Xcode command line tools (xcode-select --install).
set -euo pipefail
cd "$(dirname "$0")"
if [[ "$(uname)" != "Darwin" ]]; then
  echo "macctl only builds on macOS." >&2
  exit 1
fi
mkdir -p .build ../../resources/bin
# Swift 5 language mode: the helper is single-threaded and keeps a few globals.
swiftc -O -swift-version 5 \
  -framework AppKit -framework ApplicationServices -framework CoreGraphics \
  -o .build/macctl main.swift
cp .build/macctl ../../resources/bin/macctl
echo "Built native/macctl/.build/macctl and copied it to resources/bin/macctl"
