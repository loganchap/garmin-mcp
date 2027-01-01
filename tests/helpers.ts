// A fake GitHub, a fake Garmin and a pretend Claude. All health data is made up.
import { createHash, randomBytes } from "node:crypto";
import worker from "../src/index.ts";

export const ORIGIN = "https://garmin.example.com";
export const OWNER = 1001;
const REDIRECT = "https://claude.example.com/callback";

class FakeKV {
  store = new Map<string, string>();
  async get(key: string, options?: string | { type?: string }) {
    const value = this.store.get(key) ?? null;
    const type = typeof options === "string" ? options : options?.type;
    return value && type === "json" ? JSON.parse(value) : value;
  }
  async getWithMetadata(key: string, options?: string | { type?: string }) {
    return { value: await this.get(key, options), metadata: null };
  }
  async put(key: string, value: string) {
    this.store.set(key, value);
  }
  async delete(key: string) {
    this.store.delete(key);
  }
  async list({ prefix = "" } = {}) {
    return { keys: [...this.store.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
  }
}

export function makeEnv(overrides = {}) {
  return {
    OAUTH_KV: new FakeKV(),
    ALLOWED_GITHUB_ID: String(OWNER),
    TIMEZONE: "America/Denver",
    GITHUB_CLIENT_ID: "test-client",
    GITHUB_CLIENT_SECRET: "test-only-value",
    GARMIN_API_KEY: "test-only-key",
    ...overrides,
  };
}
export type TestEnv = ReturnType<typeof makeEnv>;

export function send(env: TestEnv, path: string, init?: RequestInit) {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException() {}, props: {} };
  return (worker.fetch as Function)(new Request(new URL(path, ORIGIN), init), env, ctx) as Promise<Response>;
}

export interface Call {
  method: string;
  url: URL;
  authorization: string | null;
}

/** Replace the internet. `garmin` answers data requests; GitHub signs in as `githubId`. */
export function fakeInternet(options: { githubId?: number; githubToken?: object; google?: object; garmin?: (url: URL) => Response } = {}) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input as RequestInfo, init);
    const url = new URL(request.url);
    calls.push({ method: request.method, url, authorization: request.headers.get("authorization") });
    if (url.href === "https://github.com/login/oauth/access_token") return Response.json(options.githubToken ?? { access_token: "github-token" });
    if (url.href === "https://api.github.com/user") return Response.json({ id: options.githubId ?? OWNER });
    if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "google-token" });
    if (url.href === "https://openidconnect.googleapis.com/v1/userinfo") return Response.json(options.google ?? { email: "Owner@example.com", email_verified: true });
    if (url.pathname.endsWith("/personal-api-key/token")) return new Response("garmin-token");
    if (url.host === "personal.connectapi.garmin.com" && options.garmin) return options.garmin(url);
    throw new Error(`Unexpected request to ${url.href}`);
  }) as typeof fetch;
  return calls;
}

const b64 = (bytes: Buffer) => bytes.toString("base64url");
const form = (values: Record<string, string>) => ({ method: "POST", body: new URLSearchParams(values) });
const cookiesFrom = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

/** Everything a browser and Claude do, up to GitHub sending the user back. */
export async function startSignIn(env: TestEnv) {
  const registered = await send(env, "/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "<b>Claude</b>", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
  });
  const { client_id } = (await registered.json()) as { client_id: string };
  const verifier = b64(randomBytes(32));
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT,
    state: "client-state",
    scope: "garmin:read",
    resource: `${ORIGIN}/mcp`,
    code_challenge: b64(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
  });
  const consent = await send(env, `/authorize?${query}`);
  const consentHtml = await consent.text();
  const handle = consentHtml.match(/name="handle" value="([^"]+)"/)?.[1] ?? "";
  const consentCookie = cookiesFrom(consent);
  const approve = (cookie = consentCookie, decision = "approve") =>
    send(env, `/authorize?${query}`, { ...form({ handle, decision: decision === "approve" ? "github" : decision }), headers: { cookie } });
  return { client_id, verifier, consent, consentHtml, approve };
}

export async function comeBackFromGithub(env: TestEnv, approved: Response, cookie = cookiesFrom(approved)) {
  const github = new URL(approved.headers.get("location") ?? "");
  return send(env, `/callback?code=github-code&state=${github.searchParams.get("state")}`, { headers: { cookie } });
}

export async function signIn(env: TestEnv, method = "github"): Promise<string> {
  const flow = await startSignIn(env);
  const approved = await flow.approve(undefined, method);
  const back = await comeBackFromGithub(env, approved);
  const code = new URL(back.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const response = await send(env, "/token", form({
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT,
    client_id: flow.client_id,
    code_verifier: flow.verifier,
    resource: `${ORIGIN}/mcp`,
  }));
  return ((await response.json()) as { access_token: string }).access_token;
}

export async function rpc(env: TestEnv, token: string | undefined, method: string, params = {}) {
  const response = await send(env, "/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await response.text();
  const json = text.match(/^data: (.+)$/m)?.[1] ?? text;
  return { status: response.status, headers: response.headers, body: json.startsWith("{") ? JSON.parse(json) : json };
}

export async function callTool(env: TestEnv, token: string, name: string, args = {}) {
  const { body } = await rpc(env, token, "tools/call", { name, arguments: args });
  return { text: body.result.content[0].text as string, isError: Boolean(body.result.isError) };
}
