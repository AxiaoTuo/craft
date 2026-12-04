FROM rust:1.85-bookworm AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    pkg-config \
    libssl-dev \
    libgtk-3-dev \
    libwebkit2gtk-4.1-dev \
    librsvg2-dev \
    libayatana-appindicator3-dev \
    nodejs \
    npm \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .
RUN mkdir -p dist && echo "<!doctype html><html><body>kb-server</body></html>" > dist/index.html
RUN cargo build --release --manifest-path src-tauri/Cargo.toml --bin kb-server

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    python3 \
    nodejs \
    libwebkit2gtk-4.1-0 \
    libgtk-3-0 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/src-tauri/target/release/kb-server /usr/local/bin/kb-server

ENV KB_LISTEN_ADDR=0.0.0.0:27125
ENV KB_VAULT_ROOT=/data/Blog-Notes
ENV KB_CONFIG_DIR=/data/.kb-server
EXPOSE 27125

CMD ["/usr/local/bin/kb-server"]
