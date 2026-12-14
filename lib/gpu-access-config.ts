import { env } from "cloudflare:workers";

export function gpuAccessBindings() {
  const bindings = env as unknown as {
    DB: D1Database;
    GPU_ACCESS_TRUST_GATEWAY?: string;
    GPU_ACCESS_OWNER_EMAIL?: string;
    GPU_ACCESS_OWNER_USERNAME?: string;
    GPU_TELEMETRY_INGEST_KEY?: string;
  };

  return {
    db: bindings.DB,
    settings: {
      trustGateway: bindings.GPU_ACCESS_TRUST_GATEWAY === "1",
      ownerEmail: bindings.GPU_ACCESS_OWNER_EMAIL,
      ownerUsername: bindings.GPU_ACCESS_OWNER_USERNAME,
    },
    ingestKey: bindings.GPU_TELEMETRY_INGEST_KEY,
  };
}
