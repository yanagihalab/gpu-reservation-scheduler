import vinext from "vinext";
import { defineConfig } from "vite";
import { configureToolEnvironment } from "./scripts/tool-environment.mjs";
import { developmentIdentityGateway } from "./scripts/vite/development-identity.ts";

const enableLocalAuth = process.env.GPU_SCHEDULER_LOCAL_AUTH === "1";

export default defineConfig(async () => {
  configureToolEnvironment(process.cwd());

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: {
      host: "127.0.0.1",
      strictPort: true,
      fs: {
        deny: [
          ".env",
          ".env.*",
          ".dev.vars*",
          "*.env",
          "*.env.*",
          "*.{crt,key,pem,p12,pfx}",
          "**/.git/**",
          "**/.local-runtime/**",
          "**/.wrangler/**",
        ],
      },
      watch: { ignored: ["**/.local-runtime/**"] },
    },
    plugins: [
      vinext(),
      developmentIdentityGateway(enableLocalAuth),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        inspectorPort: false,
        config: {
          main: "./worker/index.ts",
          compatibility_flags: ["nodejs_compat"],
          d1_databases: [{ binding: "DB", database_name: "gpu-reservations-local", database_id: "00000000-0000-4000-8000-000000000000" }],
        },
      }),
    ],
  };
});
