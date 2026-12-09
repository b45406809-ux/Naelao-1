FROM bash:5.2.37

# Pin the GNU userland tools used by the compatibility corpus. The generator builds this image
# locally and runs it with no network, a read-only root, a bounded workspace, and no capabilities.
RUN --mount=type=secret,id=ca_bundle,target=/etc/ssl/cert.pem \
    apk add --no-cache \
      jq=1.8.2-r0 \
      yq-go=4.54.1-r1 \
      zip=3.0-r13 \
      unzip=6.0-r16
