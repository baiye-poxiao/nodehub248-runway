# Berlin Runway (prepared 2026-12-20, NOT yet deployed): official sing-box
# 1.14.10 bare core, VLESS-WS inbound, UUID only from env NODE_UUID.
FROM debian:bookworm-slim
ARG SB_SHA=735c69efe07748af75f29ab5cb6c75b233980cc8591cb8439b037e2d1d1d00ef
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
 && curl -fsSL -o /tmp/sb.tar.gz https://github.com/SagerNet/sing-box/releases/download/v1.14.10/sing-box-1.14.10-linux-amd64.tar.gz \
 && echo "$SB_SHA  /tmp/sb.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/sb.tar.gz -C /tmp \
 && install -m 755 /tmp/sing-box-1.14.10-linux-amd64/sing-box /usr/local/bin/sing-box \
 && rm -rf /tmp/sb.tar.gz /tmp/sing-box-1.14.10-linux-amd64 /var/lib/apt/lists/* \
 && apt-get purge -y curl && apt-get autoremove -y
COPY entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh
USER 65534:65534
EXPOSE 3000
ENV PORT=3000 WS_PATH=/ws
ENTRYPOINT ["/entrypoint.sh"]
