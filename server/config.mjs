import { createHash } from "node:crypto";
import { resolve } from "node:path";

export const listenHost = "127.0.0.1";
export const proxyKeyHeader = "X-GPU-Proxy-Key";

export function hashProxyKey(key) {
  return createHash("sha256").update(key).digest();
}

export function readServerConfig(env) {
  const port = Number(env.GPU_SERVER_PORT ?? 8788);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("GPU_SERVER_PORT must be a TCP port number.");
  }

  const url = new URL(env.GPU_PUBLIC_ORIGIN ?? `http://${listenHost}:${port}`);
  const https = url.protocol === "https:";
  const loopbackHttp = url.protocol === "http:" && ["localhost", listenHost].includes(url.hostname);
  if ((!https && !loopbackHttp) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("GPU_PUBLIC_ORIGIN must be an HTTPS origin or a loopback HTTP origin.");
  }

  const proxyKey = env.GPU_PROXY_KEY;
  if (proxyKey !== undefined && (!https || !/^[A-Za-z0-9_-]{32,512}$/.test(proxyKey))) {
    throw new Error("GPU_PROXY_KEY requires HTTPS and a token of 32–512 URL-safe characters.");
  }
  const trustGateway = env.GPU_ACCESS_TRUST_GATEWAY === "1";
  if (trustGateway && (!proxyKey || !env.GPU_ACCESS_OWNER_EMAIL?.trim() || !env.GPU_ACCESS_OWNER_USERNAME?.trim())) {
    throw new Error("Administrator gateway requires the proxy key and both owner identity settings.");
  }

  return {
    port,
    origin: url.origin,
    host: url.host,
    databasePath: resolve(env.GPU_DB_PATH ?? ".local-runtime/data/reservations.sqlite"),
    proxyKeyHash: proxyKey ? hashProxyKey(proxyKey) : null,
    brokerKey: env.GPU_ACCESS_BROKER_KEY,
    ingestKey: env.GPU_TELEMETRY_INGEST_KEY,
    accessSettings: {
      trustGateway,
      ownerEmail: env.GPU_ACCESS_OWNER_EMAIL,
      ownerUsername: env.GPU_ACCESS_OWNER_USERNAME,
    },
  };
}
