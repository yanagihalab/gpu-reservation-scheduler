import { timingSafeEqual } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { handleGpuAccess } from "../lib/gpu-access.mjs";
import { handleGpuAdmin } from "../lib/gpu-admin.mjs";
import { handleGpuApi } from "../lib/gpu-api.mjs";
import { showGpuAdmin, showGpuDashboard } from "../lib/gpu-pages.mjs";
import { handleGpuTelemetry } from "../lib/gpu-telemetry.mjs";
import { hashProxyKey, proxyKeyHeader } from "./config.mjs";
import { openSchedulerDatabase } from "./sqlite.mjs";

const publicDirectory = new URL("../public/", import.meta.url);
const requestBodyLimit = 512 * 1024;
const contentTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".py", "text/x-python; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".woff2", "font/woff2"],
]);

function reply(text, status) {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function readRequestBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > requestBodyLimit) return null;
    chunks.push(chunk);
  }
  return chunks.length ? Buffer.concat(chunks, size) : undefined;
}

async function staticFile(pathname, head) {
  if (!/^\/[A-Za-z0-9_./-]+$/.test(pathname) || pathname.split("/").some((part) => part.startsWith("."))) {
    return reply("Not found", 404);
  }
  const type = contentTypes.get(extname(pathname));
  if (!type) return reply("Not found", 404);
  try {
    const root = await realpath(fileURLToPath(publicDirectory));
    const asset = await realpath(fileURLToPath(new URL(pathname.slice(1), publicDirectory)));
    if (!asset.startsWith(root + sep)) return reply("Not found", 404);
    return new Response(head ? null : await readFile(asset), {
      headers: {
        "Content-Type": type,
        "Cache-Control": "public, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code)) return reply("Not found", 404);
    throw error;
  }
}

function routeRequest(request, db, config, templates) {
  const path = new URL(request.url).pathname;
  const { accessSettings, brokerKey, ingestKey } = config;
  if (path === "/api/reservations") return handleGpuApi(request, db, accessSettings);
  if (path === "/api/telemetry") return handleGpuTelemetry(request, db, ingestKey, accessSettings);
  if (/^\/api\/access\/[a-z]+$/.test(path)) return handleGpuAccess(request, db, { brokerKey });
  if (/^\/api\/admin\/[a-z]+$/.test(path)) return handleGpuAdmin(request, db, accessSettings);
  if (request.method !== "GET" && request.method !== "HEAD") return reply("Method not allowed", 405);
  if (path === "/") return showGpuDashboard(request, db, accessSettings, templates);
  if (path === "/admin") return showGpuAdmin(request, db, accessSettings, templates.admin);
  return staticFile(path, request.method === "HEAD");
}

async function prepareRequest(incoming, config) {
  if (incoming.headers.host?.toLowerCase() !== config.host.toLowerCase() || !incoming.url?.startsWith("/")) {
    return reply("Invalid host or request target", 400);
  }
  const url = URL.parse(incoming.url, config.origin);
  if (url?.origin !== config.origin) return reply("Invalid request target", 400);
  const headers = new Headers(Object.entries(incoming.headers)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => [name, Array.isArray(value) ? value.join(", ") : value]));
  const suppliedProxyKey = headers.get(proxyKeyHeader);
  headers.delete(proxyKeyHeader);
  if (config.proxyKeyHash &&
      (!suppliedProxyKey || !timingSafeEqual(hashProxyKey(suppliedProxyKey), config.proxyKeyHash))) {
    return reply("Forbidden", 403);
  }
  if (!config.accessSettings.trustGateway) {
    headers.delete("X-GPU-Authenticated-Id");
    headers.delete("X-GPU-Authenticated-Email");
  }

  const method = incoming.method;
  if (method === "GET" || method === "HEAD") return new Request(url, { method, headers });
  if (Number(headers.get("Content-Length")) > requestBodyLimit) return reply("Request too large", 413);
  const body = await readRequestBody(incoming);
  if (body === null) return reply("Request too large", 413);
  return new Request(url, { method, headers, body });
}

async function sendResponse(outgoing, response, head) {
  const headers = Object.fromEntries(response.headers);
  const cookies = response.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;
  if (response.status === 413) headers.Connection = "close";
  const body = head ? null : Buffer.from(await response.arrayBuffer());
  outgoing.writeHead(response.status, headers);
  outgoing.end(body);
}

export function createPrivateServer(config) {
  const templates = {
    access: readFileSync(new URL("../app/access.html", import.meta.url), "utf8"),
    dashboard: readFileSync(new URL("../app/dashboard.html", import.meta.url), "utf8"),
    admin: readFileSync(new URL("../app/admin.html", import.meta.url), "utf8"),
  };
  const db = openSchedulerDatabase(config.databasePath);
  const server = createServer({ requestTimeout: 15_000 }, async (incoming, outgoing) => {
    try {
      const request = await prepareRequest(incoming, config);
      const response = request instanceof Request
        ? await routeRequest(request, db, config, templates)
        : request;
      if (!incoming.readableEnded) incoming.resume();
      await sendResponse(outgoing, response, incoming.method === "HEAD");
    } catch (error) {
      console.error("Private server request failed:", error.code ?? error.name);
      if (outgoing.destroyed) return;
      if (outgoing.headersSent) outgoing.destroy();
      else await sendResponse(outgoing, reply("Server error", 500), false);
    }
  });
  server.once("close", () => db.close());
  return server;
}
