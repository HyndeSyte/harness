# Pinned base image: Home Assistant's Alpine + Python, release 2026.08.0
# (python 3.13, alpine 3.24). It carries s6-overlay (hence init: false in
# config.yaml), CA certificates and tzdata.
ARG BUILD_FROM=ghcr.io/home-assistant/base-python:3.13-alpine3.24-2026.08.0
FROM ${BUILD_FROM}

# Nothing is downloaded or installed here: the harness uses only the
# Python standard library, so the build on the Pi is a copy, not a fetch.
COPY app /opt/harness
COPY rootfs /
# The build identifier (ninth round): one hash over every shipped file, this Dockerfile, config.yaml
# and rootfs included, kept in /opt/harness/BUILD_ID so the install step runs once per build.
COPY Dockerfile config.yaml /tmp/harness-build/
COPY rootfs /tmp/harness-build/rootfs

RUN python3 /opt/harness/harness/buildid.py /tmp/harness-build /opt/harness > /opt/harness/BUILD_ID \
    && rm -rf /tmp/harness-build \
    && chmod a+x /etc/services.d/harness/run /etc/services.d/harness/finish \
    && bash -n /etc/services.d/harness/run && bash -n /etc/services.d/harness/finish
# A version that can't start or turn its loop fails here, so the one before stays installed and running (rehearse.py).
# Quoted apart: any failed step makes Docker print the lines near it, and the Ship run searches the log for those two words.
RUN mkdir /tmp/rehearsal && cd /opt/harness \
    && { TMPDIR=/tmp/rehearsal python3 -m harness.rehearse || { echo "REHEARSAL" FAILED: not installed; exit 1; }; } \
    && rm -rf /tmp/rehearsal

LABEL \
    io.hass.type="addon" \
    io.hass.version="0.29.15" \
    org.opencontainers.image.title="Harness" \
    org.opencontainers.image.description="Deterministic calendar specialist behind Cain on Discord"
