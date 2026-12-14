import { listenHost, readServerConfig } from "./config.mjs";
import { createPrivateServer } from "./http.mjs";

const config = readServerConfig(process.env);
const server = createPrivateServer(config);
server.listen(config.port, listenHost, () => {
  console.log(`GPU reservation service listening at http://${listenHost}:${config.port}`);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close());
}
