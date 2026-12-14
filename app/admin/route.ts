import admin from "../admin.html?raw";
import { gpuAccessBindings } from "../../lib/gpu-access-config";
import { showGpuAdmin } from "../../lib/gpu-pages.mjs";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const { db, settings } = gpuAccessBindings();
  return showGpuAdmin(request, db, settings, admin);
}
