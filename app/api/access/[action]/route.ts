import { env } from "cloudflare:workers";
import { handleGpuAccess } from "../../../../lib/gpu-access.mjs";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  const bindings = env as unknown as { DB: D1Database; GPU_ACCESS_BROKER_KEY?: string };
  return handleGpuAccess(request, bindings.DB, { brokerKey: bindings.GPU_ACCESS_BROKER_KEY });
}
