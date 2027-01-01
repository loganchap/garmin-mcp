// Lets the Worker code run in plain Node for tests.
import { registerHooks } from "node:module";

Object.assign(globalThis, { Cloudflare: { compatibilityFlags: { global_fetch_strictly_public: true } } });
registerHooks({
  resolve: (name, context, next) =>
    name === "cloudflare:workers"
      ? { url: "data:text/javascript,export class WorkerEntrypoint {}; export const env = {};", shortCircuit: true }
      : next(name, context),
});
