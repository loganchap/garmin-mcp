// The lock. GitHub proves who you are; ALLOWED_GITHUB_ID decides if you get in.
//
//   1. /authorize  shows which app is asking, with Allow and Deny
//   2. GitHub      signs you in
//   3. /callback   checks your GitHub ID, then gives the app a pass
import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  type ConsentDescription,
} from "@cloudflare/workers-oauth-provider";
import type { Env, Props } from "./env.ts";

export const SCOPE = "garmin:read";

/** Fails closed: a missing setting or missing ID never matches. */
export function isOwner(githubId: unknown, env: Env): boolean {
  return typeof githubId === "string" && /^\d+$/.test(githubId) && githubId === env.ALLOWED_GITHUB_ID;
}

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
  const oauth = env.OAUTH_PROVIDER;
  const authRequest = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  consent.headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(consentPage(details, consent.handle), { headers: consent.headers });
}

async function submitConsent(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const form = await request.formData();
  const handle = String(form.get("handle") ?? "");
  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }

  const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE] });
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const { state, headers } = await oauth.beginUpstream(approved.request, {
    data: { verifier },
    headers: approved.headers,
  });
  const github = new URL("https://github.com/login/oauth/authorize");
  github.search = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: callbackUrl(request),
    state,
    code_challenge: base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    code_challenge_method: "S256",
    allow_signup: "false",
    // No scope: GitHub shares only the public profile.
  }).toString();
  headers.set("Location", github.href);
  return new Response(null, { status: 302, headers });
}

async function finishSignIn(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const { request: original, data, headers } = await oauth.finishUpstream<{ verifier: string }>(request);
  const params = new URL(request.url).searchParams;
  const code = params.get("code");
  if (params.get("error") || !code) {
    headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
    return new Response(null, { status: 302, headers });
  }

  const { githubId, problem } = await getGithubId(code, data.verifier, callbackUrl(request), env);
  if (!githubId) return page("Can't sign in", `GitHub sign-in failed (${escape(problem ?? "unknown")}). Try connecting again.`, 502);
  if (!isOwner(githubId, env)) return page("Not allowed", "This server is private.", 403);

  const { redirectTo } = await oauth.completeAuthorization({
    request: original,
    userId: githubId,
    metadata: {},
    scope: [SCOPE],
    props: { githubId } satisfies Props,
  });
  headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers });
}

/**
 * Ask GitHub who signed in. GitHub's token is used once here and never stored.
 * `problem` is a short reason for the error page. It never holds a secret or token.
 */
async function getGithubId(
  code: string,
  verifier: string,
  redirectUri: string,
  env: Env,
): Promise<{ githubId?: string; problem?: string }> {
  try {
    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "garmin-mcp" },
      body: JSON.stringify({
        // Pasting into a terminal can add a stray space or line break.
        client_id: env.GITHUB_CLIENT_ID.trim(),
        client_secret: env.GITHUB_CLIENT_SECRET.trim(),
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenResponse.ok) return { problem: `token step, status ${tokenResponse.status}` };
    const result = (await tokenResponse.json()) as { access_token?: string; error?: string };
    if (!result.access_token) return { problem: result.error ?? "no token returned" };

    const userResponse = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${result.access_token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "garmin-mcp",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!userResponse.ok) return { problem: `profile step, status ${userResponse.status}` };
    const { id } = (await userResponse.json()) as { id?: number };
    return typeof id === "number" ? { githubId: String(id) } : { problem: "no account ID returned" };
  } catch {
    return { problem: "couldn't reach GitHub or read its reply" };
  }
}

const callbackUrl = (request: Request) => `${new URL(request.url).origin}/callback`;

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  const text = String.fromCharCode(...new Uint8Array(bytes));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The app chooses its own name, so treat it as untrusted text. */
export const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function consentPage(details: ConsentDescription, handle: string): string {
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
<p>It will be able to <strong>read</strong> your Garmin data. It can't change anything. Next, you'll sign in with GitHub.</p>
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <button name="decision" value="approve">Allow</button>
  <button name="decision" value="deny" class="deny">Deny</button>
</form>`,
  );
}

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
