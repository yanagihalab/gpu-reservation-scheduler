import { gpuAccessBindings } from "../../../lib/gpu-access-config";
import { handleGpuApi } from "../../../lib/gpu-api.mjs";

export const dynamic = "force-dynamic";

function handle(request: Request) {
  const { db, settings } = gpuAccessBindings();
  return handleGpuApi(request, db, settings);
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
