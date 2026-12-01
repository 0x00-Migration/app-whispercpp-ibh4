#!/usr/bin/env bash
# Runtime dependencies for acdev runtime on Ubuntu 24.04 (GStreamer, PipeWire, Vulkan/lavapipe).
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq \
  libgstreamer1.0-0 \
  libgstreamer-plugins-base1.0-0 \
  libpipewire-0.3-0 \
  gstreamer1.0-plugins-base \
  gstreamer1.0-plugins-good \
  gstreamer1.0-libav \
  mesa-vulkan-drivers \
  libvulkan1 \
  vulkan-tools \
  libegl1 \
  libgl1
echo "=== missing libraries ==="
ldd "$HOME/.acdev/versions/0.1.3/libexec/acdev" 2>&1 | grep 'not found' || echo none
echo "=== vulkan summary ==="
vulkaninfo --summary 2>&1 | head -30 || true
