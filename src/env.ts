import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

/** Settings (wrangler.jsonc), storage, and secrets (set with the `npm run` commands in package.json). */
export interface Env {
  OAUTH_KV: KVNamespace;
  /** Added by the OAuth library while it handles a request. */
  OAUTH_PROVIDER: OAuthHelpers;
  TIMEZONE: string;
  // How you sign in. Set up GitHub, Google or both.
  /** The numeric ID of the one GitHub account allowed in. Not a secret. */
  ALLOWED_GITHUB_ID?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** The one Google account allowed in. */
  ALLOWED_GOOGLE_EMAIL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GARMIN_API_KEY?: string;
}

/** What each access token remembers about who signed in. */
export interface Props {
  signIn: "github" | "google";
  /** GitHub ID or Google email. */
  id: string;
}
