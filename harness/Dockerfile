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
# config.yaml then stays beside the package, where the package reads its version. The build fails unless that
# config.yaml reads strictly as one version (harness/versioncheck.py: no key twice, nothing YAML would refuse) and
# it equals the version the package imports and this file's io.hass.version label. A failed check exits non-zero
# by itself, with no assert, so it holds under python -O too.
COPY Dockerfile config.yaml /tmp/harness-build/
COPY rootfs /tmp/harness-build/rootfs

RUN python3 /opt/harness/harness/buildid.py /tmp/harness-build /opt/harness > /opt/harness/BUILD_ID \
    && mv /tmp/harness-build/config.yaml /opt/harness/config.yaml \
    && chmod a+x /etc/services.d/harness/run /etc/services.d/harness/finish \
    && python3 -c "import sys; sys.path.insert(0, '/opt/harness'); import harness, harness.controller, harness.setup_web, harness.versioncheck as v; sys.exit(v.check(harness.__version__, '/opt/harness/config.yaml', '/tmp/harness-build/Dockerfile'))" \
    && rm -rf /tmp/harness-build

LABEL \
    io.hass.type="addon" \
    io.hass.version="0.29.3" \
    org.opencontainers.image.title="Harness" \
    org.opencontainers.image.description="Deterministic calendar specialist behind Cain on Discord"
