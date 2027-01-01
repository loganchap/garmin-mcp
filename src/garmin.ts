// Reads from Garmin's official Personal API. The only POST trades the key for a token.
// https://developer.garmin.com/gc-developer-program/personal/personal-api
import type { Env } from "./env.ts";

const BASE_URL = "https://personal.connectapi.garmin.com";
const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
const CACHE_KEY = "garmin:token";
/** Tokens last 24 hours. Replace them a little early. */
const TOKEN_SECONDS = 23 * 3600;

/** An error whose message is safe and useful to show to Claude. */
export class GarminError extends Error {}

export class GarminClient {
  readonly #env: Env;
  #token: Promise<string> | undefined;

  constructor(env: Env) {
    this.#env = env;
  }

  /** Returns null when Garmin has no data. */
  async get<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T | null> {
    const url = new URL(path, BASE_URL);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    this.#token ??= this.#cachedToken();
    let response = await this.#send(url, await this.#token);
    if (response.status === 401) {
      this.#token = this.#newToken();
      response = await this.#send(url, await this.#token);
    }
    if (response.status === 204) return null;
    if (response.status === 429) throw new GarminError("Garmin is limiting requests. Wait a few minutes and try again.");
    if (!response.ok) throw new GarminError(`Garmin returned an error (${response.status}). Try a different date or try later.`);
    const text = await response.text();
    return text ? (JSON.parse(text) as T) : null;
  }

  #send(url: URL, token: string): Promise<Response> {
    return request(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  }

  async #cachedToken(): Promise<string> {
    const stored = await this.#env.OAUTH_KV.get(CACHE_KEY);
    return (stored && (await this.#decrypt(stored))) || this.#newToken();
  }

  async #newToken(): Promise<string> {
    const response = await request(new URL(TOKEN_PATH, BASE_URL), {
      method: "POST",
      headers: { Authorization: `ApiKey ${this.#apiKey()}`, Accept: "*/*" },
    });
    if (response.status === 401 || response.status === 403) {
      throw new GarminError("Garmin rejected the API key. It may have expired. Create a new one and run `npm run garmin-key`.");
    }
    if (!response.ok) throw new GarminError(`Garmin sign-in failed (${response.status}). Try again later.`);
    const token = readToken(await response.text());
    await this.#env.OAUTH_KV.put(CACHE_KEY, await this.#encrypt(token), { expirationTtl: TOKEN_SECONDS });
    return token;
  }

  #apiKey(): string {
    if (!this.#env.GARMIN_API_KEY) throw new GarminError("Garmin isn't connected yet. Add the key with `npm run garmin-key`.");
    return this.#env.GARMIN_API_KEY;
  }

  // The stored token is encrypted with a key made from the API key, so replacing
  // the API key also makes the old stored token unreadable.
  async #cryptoKey(): Promise<CryptoKey> {
    const bytes = new TextEncoder().encode(`garmin-token-cache:${this.#apiKey()}`);
    return crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", bytes), "AES-GCM", false, ["encrypt", "decrypt"]);
  }

  async #encrypt(text: string): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await this.#cryptoKey(), new TextEncoder().encode(text));
    return JSON.stringify({ iv: toBase64(iv), data: toBase64(new Uint8Array(data)) });
  }

  async #decrypt(stored: string): Promise<string | undefined> {
    const key = await this.#cryptoKey();
    try {
      const { iv, data } = JSON.parse(stored) as { iv: string; data: string };
      return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv) }, key, fromBase64(data)));
    } catch {
      return undefined;
    }
  }
}

async function request(url: URL, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new GarminError("Couldn't reach Garmin. Try again later.");
  }
}

/** Garmin may answer with the bare token or with JSON holding it. */
function readToken(body: string): string {
  const text = body.trim();
  let token: unknown = text.replace(/^"|"$/g, "");
  if (text.startsWith("{")) {
    const json = JSON.parse(text) as Record<string, unknown>;
    token = json.access_token ?? json.accessToken ?? json.token;
  }
  if (typeof token !== "string" || !token) throw new GarminError("Garmin sign-in returned something unexpected.");
  return token;
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
