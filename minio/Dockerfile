# MinIO built from source with security-backports.patch applied.
#
# Upstream MinIO is archived and its images are gone from Docker Hub and quay.io,
# so Onebase builds its own. CI (.github/workflows/build.yml) publishes this as
# ghcr.io/<owner>/onebase-minio:<tag>, where <tag> is the one named in
# docker-compose.yml. To change the patch or the base release: edit here, raise
# the `-onebase.N` suffix in docker-compose.yml, and release.
#
# MinIO is AGPLv3: the patch in this folder is the complete set of changes to it.

FROM golang:1.24-alpine AS build
# The upstream release the patch applies to.
ARG MINIO_TAG=RELEASE.2025-04-08T15-41-24Z
RUN apk add --no-cache git
WORKDIR /src
RUN git clone --quiet --depth 1 --branch "$MINIO_TAG" https://github.com/minio/minio.git .
RUN go mod download
COPY security-backports.patch /tmp/
RUN git apply /tmp/security-backports.patch
# Same flags as upstream's `make hotfix`: the binary reports the upstream release
# time (the dashboard's Versions page reads it) with a hotfix suffix on the tag.
RUN VERSION=$(echo "${MINIO_TAG#RELEASE.}" | sed -E 's/T([0-9]{2})-([0-9]{2})-/T\1:\2:/') && \
    LDFLAGS=$(MINIO_RELEASE=RELEASE MINIO_HOTFIX=hotfix.onebase go run buildscripts/gen-ldflags.go "$VERSION") && \
    CGO_ENABLED=0 go build -tags kqueue -trimpath -ldflags "$LDFLAGS" -o /minio .

FROM alpine:3.22
# curl is the healthcheck in docker-compose.yml.
RUN apk add --no-cache ca-certificates curl
COPY --from=build /minio /usr/bin/minio
COPY --from=build /src/dockerscripts/docker-entrypoint.sh /usr/bin/docker-entrypoint.sh
ENTRYPOINT ["/usr/bin/docker-entrypoint.sh"]
VOLUME ["/data"]
CMD ["minio"]
