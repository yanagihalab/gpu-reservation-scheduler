import dashboard from "./dashboard.html?raw";
import access from "./access.html?raw";
import { gpuAccessBindings } from "../lib/gpu-access-config";
import { showGpuDashboard } from "../lib/gpu-pages.mjs";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const { db, settings } = gpuAccessBindings();
  return showGpuDashboard(request, db, settings, { access, dashboard });
}
