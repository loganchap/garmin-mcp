import assert from "node:assert/strict";
import { test } from "node:test";
import { comeBackFromGithub, fakeInternet, makeEnv, rpc, send, signIn, startSignIn } from "./helpers.ts";

const noGithub = { ALLOWED_GITHUB_ID: "", GITHUB_CLIENT_ID: "", GITHUB_CLIENT_SECRET: "" };
const withGoogle = () =>
  makeEnv({ ...noGithub, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", ALLOWED_GOOGLE_EMAIL: "owner@example.com" });

test("with nothing set up, nobody can sign in", async () => {
  fakeInternet();
  assert.equal((await send(makeEnv(noGithub), "/authorize?client_id=x")).status, 503);
});

test("only the sign-ins that are set up are offered", async () => {
  fakeInternet();
  const { consentHtml } = await startSignIn(withGoogle());
  assert.match(consentHtml, /value="google"/);
  assert.doesNotMatch(consentHtml, /value="github"/);
});

test("Google: the owner gets in", async () => {
  fakeInternet();
  const env = withGoogle();
  assert.equal((await rpc(env, await signIn(env, "google"), "tools/list")).status, 200);
});

test("Google: a stranger or an unverified email is refused", async () => {
  for (const google of [{ email: "other@example.com", email_verified: true }, { email: "owner@example.com" }]) {
    fakeInternet({ google });
    const env = withGoogle();
    const back = await comeBackFromGithub(env, await (await startSignIn(env)).approve(undefined, "google"));
    assert.ok(back.status === 403 || back.status === 502);
    assert.equal(back.headers.get("location"), null);
  }
});
