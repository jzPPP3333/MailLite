# syntax=docker/dockerfile:1
ARG EDITION=full

FROM node:22-alpine AS web-builder
ARG EDITION
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN mkdir -p /src/internal/server/dist /src/internal/server/dist_lite && \
    if [ "$EDITION" = "lite" ]; then npm run build:lite; else npm run build; fi

FROM golang:1.27-alpine AS go-builder
ARG EDITION
ARG VERSION=v1.0.0
ENV CGO_ENABLED=0 \
    GOTOOLCHAIN=auto
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY --from=web-builder /src/internal/server/dist ./internal/server/dist
COPY --from=web-builder /src/internal/server/dist_lite ./internal/server/dist_lite
RUN if [ "$EDITION" = "lite" ]; then \
      go build -tags lite -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /out/mailbox-hub ./cmd/mailbox-hub; \
    else \
      go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /out/mailbox-hub ./cmd/mailbox-hub; \
    fi

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata && \
    addgroup -S mailbox && adduser -S -G mailbox mailbox && \
    mkdir -p /data && chown -R mailbox:mailbox /data
COPY --from=go-builder /out/mailbox-hub /usr/local/bin/mailbox-hub
USER mailbox
VOLUME ["/data"]
EXPOSE 18888
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:18888/api/health >/dev/null || exit 1
ENTRYPOINT ["mailbox-hub"]
CMD ["serve", "--host", "0.0.0.0", "--port", "18888", "--data-dir", "/data", "--require-auth"]
