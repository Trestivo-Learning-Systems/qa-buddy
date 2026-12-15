#!/bin/sh
set -eu
cd "$(dirname "$0")"
swiftc -O Agent.swift -framework Cocoa -framework ApplicationServices -o qa-buddy-macos-agent
echo "Built $(pwd)/qa-buddy-macos-agent"
