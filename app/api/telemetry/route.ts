import { gpuAccessBindings } from "../../../lib/gpu-access-config";
import { handleGpuTelemetry } from "../../../lib/gpu-telemetry.mjs";

export const dynamic = "force-dynamic";

function handle(request: Request) {
  const { db, settings, ingestKey } = gpuAccessBindings();
  return handleGpuTelemetry(request, db, ingestKey, settings);
}

export { handle as GET, handle as POST };
