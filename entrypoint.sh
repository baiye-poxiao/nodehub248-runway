#!/bin/sh
set -eu
: "${NODE_UUID:?NODE_UUID env missing}"
PORT="${PORT:-3000}"; WS_PATH="${WS_PATH:-/ws}"
cat > /tmp/sing-box.json <<JSON
{"log":{"level":"warn"},"inbounds":[{"type":"vless","tag":"in","listen":"::","listen_port":$PORT,"users":[{"uuid":"$NODE_UUID"}],"transport":{"type":"ws","path":"$WS_PATH"}}],"outbounds":[{"type":"direct","tag":"direct"}]}
JSON
exec /usr/local/bin/sing-box run -c /tmp/sing-box.json
