// The lock. You prove who you are; the server's settings decide if you get in.
//
//   1. /authorize  shows which app is asking, and the ways to sign in
//   2. GitHub or Google signs you in
//   3. /callback   checks the account, then gives the app a pass
import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  type ConsentDescription,
} from "@cloudflare/workers-oauth-provider";
import type { Env, Props } from "./env.ts";

export const SCOPE = "garmin:read";

type Provider = Props["signIn"];

/** Pasting into a terminal can add a stray space or line break. */
const clean = (value: string | undefined) => value?.trim() ?? "";

/** The sign-ins that are fully set up. Anything half set up stays off. */
export function signInMethods(env: Env): Provider[] {
  const methods: Provider[] = [];
  if (/^\d+$/.test(clean(env.ALLOWED_GITHUB_ID)) && clean(env.GITHUB_CLIENT_ID) && clean(env.GITHUB_CLIENT_SECRET)) {
    methods.push("github");
  }
  if (clean(env.ALLOWED_GOOGLE_EMAIL).includes("@") && clean(env.GOOGLE_CLIENT_ID) && clean(env.GOOGLE_CLIENT_SECRET)) {
    methods.push("google");
  }
  return methods;
}

/** Fails closed: a missing setting or missing ID never matches. */
export async function isOwner(props: Partial<Props> | undefined, env: Env): Promise<boolean> {
  const { signIn, id } = props ?? {};
  if (!signIn || typeof id !== "string" || !id || !signInMethods(env).includes(signIn)) return false;
  if (signIn === "github") return id === clean(env.ALLOWED_GITHUB_ID);
  return id === clean(env.ALLOWED_GOOGLE_EMAIL).toLowerCase();
}

const sha256 = async (value: string) =>
  base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

export async function handleAuth(request: Request, env: Env): Promise<Response> {
  try {
    const { pathname } = new URL(request.url);
    if (pathname === "/authorize" && request.method === "GET") return await showConsent(request, env);
    if (pathname === "/authorize" && request.method === "POST") return await submitConsent(request, env);
    if (pathname === "/callback" && request.method === "GET") return await finishSignIn(request, env);
    return new Response("Not found", { status: 404 });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError) return page("Can't sign in", escape(error.description), 400);
    if (error instanceof CimdFetchError) return page("Can't sign in", "The app asking for access couldn't be verified.", 400);
    throw error;
  }
}

async function showConsent(request: Request, env: Env): Promise<Response> {
  const methods = signInMethods(env);
  if (!methods.length) return page("Sign-in isn't set up", "Nobody can get in until the owner sets up a sign-in.", 503);
  const oauth = env.OAUTH_PROVIDER;
  const authRequest = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  consent.headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(consentPage(details, consent.handle, methods), { headers: consent.headers });
}

async function submitConsent(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const form = await request.formData();
  const handle = String(form.get("handle") ?? "");
  const decision = String(form.get("decision") ?? "");
  const method = signInMethods(env).find((name) => name === decision);
  if (!method) {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }

  const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE] });
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const { state, headers } = await oauth.beginUpstream(approved.request, {
    data: { verifier, method },
    headers: approved.headers,
  });
  const provider = PROVIDERS[method];
  const url = new URL(provider.authorizeUrl);
  url.search = new URLSearchParams({
    ...provider.extra,
    client_id: clean(provider.clientId(env)),
    redirect_uri: callbackUrl(request),
    state,
    code_challenge: await sha256(verifier),
    code_challenge_method: "S256",
  }).toString();
  headers.set("Location", url.href);
  return new Response(null, { status: 302, headers });
}

async function grant(
  original: Parameters<Env["OAUTH_PROVIDER"]["completeAuthorization"]>[0]["request"],
  props: Props,
  headers: Headers,
  env: Env,
): Promise<Response> {
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: original,
    userId: "owner",
    metadata: {},
    scope: [SCOPE],
    props,
  });
  headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers });
}

async function finishSignIn(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const { request: original, data, headers } = await oauth.finishUpstream<{ verifier: string; method: Provider }>(request);
  const params = new URL(request.url).searchParams;
  const code = params.get("code");
  if (params.get("error") || !code) {
    headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
    return new Response(null, { status: 302, headers });
  }

  const provider = PROVIDERS[data.method];
  const { id, problem } = await getAccount(provider, code, data.verifier, callbackUrl(request), env);
  if (!id) return page("Can't sign in", `${provider.name} sign-in failed (${escape(problem ?? "unknown")}). Try connecting again.`, 502);
  const props: Props = { signIn: data.method, id };
  if (!(await isOwner(props, env))) return page("Not allowed", "This server is private.", 403);
  return grant(original, props, headers, env);
}

const PROVIDERS = {
  github: {
    name: "GitHub",
    authorizeUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    profileUrl: "https://api.github.com/user",
    clientId: (env: Env) => env.GITHUB_CLIENT_ID,
    clientSecret: (env: Env) => env.GITHUB_CLIENT_SECRET,
    // No scope: GitHub shares only the public profile.
    extra: { allow_signup: "false" } as Record<string, string>,
    account: (profile: { id?: unknown }) => (typeof profile.id === "number" ? String(profile.id) : undefined),
  },
  google: {
    name: "Google",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    profileUrl: "https://openidconnect.googleapis.com/v1/userinfo",
    clientId: (env: Env) => env.GOOGLE_CLIENT_ID,
    clientSecret: (env: Env) => env.GOOGLE_CLIENT_SECRET,
    extra: { response_type: "code", scope: "openid email", prompt: "select_account" } as Record<string, string>,
    account: (profile: { email?: unknown; email_verified?: unknown }) =>
      typeof profile.email === "string" && profile.email_verified === true ? profile.email.toLowerCase() : undefined,
  },
};

/**
 * Ask GitHub or Google who signed in. Their token is used once here and never stored.
 * `problem` is a short reason for the error page. It never holds a secret or token.
 */
async function getAccount(
  provider: (typeof PROVIDERS)[Provider],
  code: string,
  verifier: string,
  redirectUri: string,
  env: Env,
): Promise<{ id?: string; problem?: string }> {
  try {
    const tokenResponse = await fetch(provider.tokenUrl, {
      method: "POST",
      headers: { Accept: "application/json", "User-Agent": "garmin-mcp" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clean(provider.clientId(env)),
        client_secret: clean(provider.clientSecret(env)),
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenResponse.ok) return { problem: `token step, status ${tokenResponse.status}` };
    const result = (await tokenResponse.json()) as { access_token?: string; error?: string };
    if (!result.access_token) return { problem: result.error ?? "no token returned" };

    const profileResponse = await fetch(provider.profileUrl, {
      headers: { Authorization: `Bearer ${result.access_token}`, Accept: "application/json", "User-Agent": "garmin-mcp" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!profileResponse.ok) return { problem: `profile step, status ${profileResponse.status}` };
    const id = provider.account((await profileResponse.json()) as Record<string, unknown>);
    return id ? { id } : { problem: "no verified account returned" };
  } catch {
    return { problem: `couldn't reach ${provider.name} or read its reply` };
  }
}

const callbackUrl = (request: Request) => `${new URL(request.url).origin}/callback`;

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  const text = String.fromCharCode(...new Uint8Array(bytes));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The app chooses its own name, so treat it as untrusted text. */
export const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function consentPage(details: ConsentDescription, handle: string, methods: Provider[]): string {
  const name = escape(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${escape(details.clientDomain)}</strong>.`
    : "This app registered itself, so its name isn't verified.";
  const warning = details.redirectIsLoopback
    ? "<p><strong>This sends access to an app on this computer.</strong> Continue only if you just started connecting it.</p>"
    : "";
  return html(
    `Allow ${name}?`,
    `<h1>Allow ${name}?</h1>
<p>${origin} Access will be sent to <strong>${escape(details.redirectHost)}</strong>.</p>
${warning}
<p>It will be able to <strong>read</strong> your Garmin data. It can't change anything. Sign in to allow it.</p>
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  ${methods.map((method) => BUTTONS[method]).join("\n  ")}
  <p><button name="decision" value="deny" class="deny" formnovalidate>Deny</button></p>
</form>`,
  );
}

const BUTTONS: Record<Provider, string> = {
  github: `<p><button name="decision" value="github">Allow with GitHub</button></p>`,
  google: `<p><button name="decision" value="google">Allow with Google</button></p>`,
};

function page(title: string, message: string, status: number): Response {
  return new Response(html(title, `<h1>${title}</h1><p>${message}</p>`), {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "frame-ancestors 'none'",
      "Cache-Control": "no-store",
    },
  });
}

const html = (title: string, body: string) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { max-width: 28rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; font-family: system-ui, sans-serif; background: #14181c; color: #e8ecef; }
  button { padding: .6rem 1.2rem; font: inherit; border: 1px solid #3ba776; border-radius: .4rem; background: #1f7a52; color: #fff; cursor: pointer; }
  .deny { background: transparent; border-color: #6b757d; }
</style>
${body}
</html>`;
