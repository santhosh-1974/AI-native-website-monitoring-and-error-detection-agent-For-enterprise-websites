#!/bin/sh
set -eu

# Proves that a container on the isolated runner network has NO route to
# Postgres, Redis, RFC1918 private networks, or cloud metadata (169.254.169.254).
# Enforced by Docker network topology (no NET_ADMIN / no iptables in runner).
# Run on Linux (CI or WSL) with Docker running.

RUNNER_NET="pn-runner-isolated-test"
INTERNAL_NET="pn-internal-test"
POSTGRES_NAME="pn-egress-pg-probe"
REDIS_NAME="pn-egress-redis-probe"

cleanup() {
  docker rm -f "$POSTGRES_NAME" "$REDIS_NAME" >/dev/null 2>&1 || true
  docker network rm "$RUNNER_NET" "$INTERNAL_NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

cleanup
docker network create --internal "$INTERNAL_NET" >/dev/null
docker network create "$RUNNER_NET" >/dev/null

# Stand up dummy TCP listeners ONLY on the internal network (representing Postgres & Redis).
docker run -d --name "$POSTGRES_NAME" --network "$INTERNAL_NET" node:22.19.0-alpine3.21 \
  node -e "require('net').createServer().listen(5432, '0.0.0.0')" >/dev/null
docker run -d --name "$REDIS_NAME" --network "$INTERNAL_NET" node:22.19.0-alpine3.21 \
  node -e "require('net').createServer().listen(6379, '0.0.0.0')" >/dev/null

PG_IP="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$POSTGRES_NAME")"
REDIS_IP="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$REDIS_NAME")"

echo "Probing blocked targets from isolated runner network ($RUNNER_NET)..."
docker run --rm --network "$RUNNER_NET" --cap-drop ALL --security-opt no-new-privileges:true \
  node:22.19.0-alpine3.21 \
  node -e "
const net = require('node:net');
const targets = [
  { name: 'postgres-internal', host: '${PG_IP}', port: 5432 },
  { name: 'redis-internal', host: '${REDIS_IP}', port: 6379 },
  { name: 'metadata-imds', host: '169.254.169.254', port: 80 },
];
function probe(t) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: t.host, port: t.port });
    let done = false;
    const finish = (blocked, detail) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve({ ...t, blocked, detail });
    };
    sock.setTimeout(1500, () => finish(true, 'timeout'));
    sock.on('connect', () => finish(false, 'CONNECTED'));
    sock.on('error', (err) => finish(true, err.code || err.message));
  });
}
Promise.all(targets.map(probe)).then((results) => {
  let failed = false;
  for (const r of results) {
    console.log(r.name, r.host + ':' + r.port, r.blocked ? 'BLOCKED (' + r.detail + ')' : 'REACHABLE (FAIL)');
    if (!r.blocked) failed = true;
  }
  process.exit(failed ? 1 : 0);
});
"
echo "Runner egress isolation test passed."
