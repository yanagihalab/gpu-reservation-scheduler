import { gpuAccessBindings } from "../../../../lib/gpu-access-config";
import { handleGpuAdmin } from "../../../../lib/gpu-admin.mjs";

export const dynamic = "force-dynamic";

function handle(request: Request) {
  const { db, settings } = gpuAccessBindings();
  return handleGpuAdmin(request, db, settings);
}

export { handle as GET, handle as PUT };
