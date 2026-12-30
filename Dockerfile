# syntax=docker/dockerfile:1
ARG EDITION=full

FROM --platform=$BUILDPLATFORM node:22-alpine AS web-builder
ARG EDITION
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN mkdir -p /src/internal/server/dist /src/internal/server/dist_lite && \
    if [ "$EDITION" = "lite" ]; then npm run build:lite; else npm run build; fi

FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS go-builder
ARG EDITION
ARG VERSION=v1.3.23
ARG TARGETOS
ARG TARGETARCH
ENV CGO_ENABLED=0 \
    GOTOOLCHAIN=auto
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download || (sleep 3 && go mod download)
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY --from=web-builder /src/internal/server/dist ./internal/server/dist
COPY --from=web-builder /src/internal/server/dist_lite ./internal/server/dist_lite
RUN BUILD_OS="${TARGETOS:-linux}" && \
    BUILD_ARCH="${TARGETARCH:-$(go env GOARCH)}" && \
    if [ "$EDITION" = "lite" ]; then \
      GOOS="$BUILD_OS" GOARCH="$BUILD_ARCH" go build -tags lite -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /out/mailbox-hub ./cmd/mailbox-hub && \
      if grep -aEq "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" /out/mailbox-hub; then \
        echo "ERROR: unexpected outbound module symbol in lite binary" >&2; exit 1; \
      fi; \
    else \
      GOOS="$BUILD_OS" GOARCH="$BUILD_ARCH" go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /out/mailbox-hub ./cmd/mailbox-hub; \
    fi

FROM alpine:3.21
ENV MAILLITE_LOG_FILE=off
LABEL org.opencontainers.image.title="MailLite" \
      org.opencontainers.image.description="Privacy-first lightweight multi-mailbox real-time inbox & OTP hub (Zero AI, Pure Go)" \
      org.opencontainers.image.source="https://github.com/jzPPP3333/MailLite" \
      org.opencontainers.image.licenses="MIT"
RUN apk add --no-cache ca-certificates tzdata su-exec && \
    addgroup -S mailbox && adduser -S -G mailbox mailbox && \
    mkdir -p /data && chown -R mailbox:mailbox /data
COPY --from=go-builder /out/mailbox-hub /usr/local/bin/mailbox-hub
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh && \
    ln -s /usr/local/bin/mailbox-hub /usr/local/bin/maillite && \
    ln -s /usr/local/bin/mailbox-hub /usr/local/bin/maillite-onlyin
VOLUME ["/data"]
EXPOSE 18888
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:18888/api/health >/dev/null || exit 1
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["mailbox-hub", "serve", "--host", "0.0.0.0", "--port", "18888", "--data-dir", "/data", "--require-auth"]
