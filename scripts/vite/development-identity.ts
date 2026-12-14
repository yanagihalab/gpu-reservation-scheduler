import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";

const signInPath = "/admin/sign-in";
const signOutPath = "/admin/sign-out";
const cookieName = "gpu_development_session";
const identityPrefix = "x-gpu-authenticated-";
const developmentIdentity = {
  "x-gpu-authenticated-id": "local_developer",
  "x-gpu-authenticated-email": "developer@example.test",
};

function replaceRequestHeader(request: IncomingMessage, name: string, value?: string) {
  const retained: string[] = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index].toLowerCase() !== name) {
      retained.push(request.rawHeaders[index], request.rawHeaders[index + 1]);
    }
  }
  if (value === undefined) {
    delete request.headers[name];
  } else {
    request.headers[name] = value;
    retained.push(name, value);
  }
  request.rawHeaders = retained;
}

function localRequestUrl(request: IncomingMessage, tls: boolean): URL | null {
  if (!["127.0.0.1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "")) {
    return null;
  }
  if (!/^(?:127\.0\.0\.1|localhost)(:\d+)?$/i.test(request.headers.host ?? "")) {
    return null;
  }
  try {
    const origin = new URL(`${tls ? "https" : "http"}://${request.headers.host}`);
    const url = new URL(request.url ?? "/", origin);
    return url.origin === origin.origin ? url : null;
  } catch {
    return null;
  }
}

function finish(response: ServerResponse, status: number) {
  response.statusCode = status;
  response.setHeader("Cache-Control", "no-store");
  response.end();
}

export function developmentIdentityGateway(enabled: boolean): Plugin {
  return {
    name: "development-identity",
    apply: "serve",
    configureServer(server) {
      if (enabled && server.config.server.host !== "127.0.0.1") {
        throw new Error("The development identity requires a server bound to 127.0.0.1.");
      }
      const token = enabled ? randomBytes(32).toString("base64url") : "";
      const tls = Boolean(server.config.server.https);

      server.middlewares.use((request, response, next) => {
        for (const name of Object.keys(request.headers)) {
          if (name.startsWith(identityPrefix)) replaceRequestHeader(request, name);
        }
        if (!enabled) return next();

        const url = localRequestUrl(request, tls);
        if (!url) return next();

        const cookies = (request.headers.cookie ?? "").split(";").map((cookie) => cookie.trim()).filter(Boolean);
        const localCookies = cookies.filter((cookie) => cookie.startsWith(`${cookieName}=`));
        if (localCookies.length) {
          const forwarded = cookies.filter((cookie) => !cookie.startsWith(`${cookieName}=`));
          replaceRequestHeader(request, "cookie", forwarded.join("; ") || undefined);
        }

        const signingIn = url.pathname === signInPath;
        if (!signingIn && url.pathname !== signOutPath) {
          if (localCookies.length === 1 && localCookies[0] === `${cookieName}=${token}`) {
            for (const [name, value] of Object.entries(developmentIdentity)) {
              replaceRequestHeader(request, name, value);
            }
          }
          return next();
        }

        const browserOrigin = request.headers.origin;
        const fetchSite = request.headers["sec-fetch-site"];
        if ((browserOrigin && browserOrigin !== url.origin) || fetchSite === "cross-site" || fetchSite === "same-site") {
          return finish(response, 403);
        }
        if (request.method !== "GET") {
          response.setHeader("Allow", "GET");
          return finish(response, 405);
        }
        if (request.headers.purpose === "prefetch" || request.headers["sec-purpose"] === "prefetch") {
          return finish(response, 204);
        }

        const destination = url.searchParams.get("return_to") === "/admin" && signingIn ? "/admin" : "/";
        const attributes = ["Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${signingIn ? 3600 : 0}`];
        if (tls) attributes.push("Secure");
        response.setHeader("Location", destination);
        response.setHeader("Set-Cookie", [`${cookieName}=${signingIn ? token : ""}`, ...attributes].join("; "));
        finish(response, 302);
      });
    },
  };
}
