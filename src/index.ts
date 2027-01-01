// The front door. The OAuth library checks every /mcp request for a valid pass.
import { insufficientScope, OAuthProvider, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { handleAuth, isOwner, SCOPE } from "./auth.ts";
import type { Env, Props } from "./env.ts";
import { createServer } from "./server.ts";

const DAY = 86_400;

const mcp = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const { auth, props } = ctx as unknown as OAuthResourceContext<Props>;
    // Checked again on every request, so changing a sign-in setting takes effect at once.
    if (!(await isOwner(props, env))) return new Response("Forbidden", { status: 403 });
    if (!auth.scope.includes(SCOPE)) return insufficientScope(auth, [SCOPE]);
    return createMcpHandler(() => createServer(env)).fetch(request);
  },
};

// Passes are tied to this server's address, which is read from the request so it
// doesn't need to be written in the code.
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (!provider) {
    provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcp,
      defaultHandler: { fetch: (request, env) => handleAuth(request as Request, env) },
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      clientRegistrationEndpoint: "/register",
      clientIdMetadataDocumentEnabled: true,
      scopesSupported: [SCOPE, "offline_access"],
      requiredScopes: [SCOPE],
      resourceMetadata: { resource: `${origin}/mcp`, resource_name: "Garmin Stats" },
      accessTokenTTL: 3600,
      refreshTokenTTL: 180 * DAY,
      refreshTokenIdleTTL: 30 * DAY,
    });
    providers.set(origin, provider);
  }
  return provider;
}

export default {
  fetch: (request, env, ctx) => providerFor(new URL(request.url).origin).fetch(request, env, ctx),
} satisfies ExportedHandler<Env>;
