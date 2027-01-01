import assert from "node:assert/strict";
import { test } from "node:test";
import { isOwner } from "../src/auth.ts";
import { comeBackFromGithub, fakeInternet, makeEnv, rpc, send, signIn, startSignIn } from "./helpers.ts";

test("no pass: refused, and told where to sign in", async () => {
  fakeInternet();
  const { status, headers } = await rpc(makeEnv(), undefined, "tools/list");
  assert.equal(status, 401);
  assert.match(headers.get("www-authenticate") ?? "", /oauth-protected-resource/);
});

test("made-up pass: refused", async () => {
  fakeInternet();
  assert.equal((await rpc(makeEnv(), "not-a-real-pass", "tools/list")).status, 401);
});

test("the owner gets in", async () => {
  fakeInternet();
  const env = makeEnv();
  const { status, body } = await rpc(env, await signIn(env), "tools/list");
  assert.equal(status, 200);
  assert.ok(body.result.tools.length > 0);
});

test("a stranger with a real GitHub account is refused and gets no code", async () => {
  fakeInternet({ githubId: 2002 });
  const env = makeEnv();
  const back = await comeBackFromGithub(env, await (await startSignIn(env)).approve());
  assert.equal(back.status, 403);
  assert.equal(back.headers.get("location"), null);
});

test("changing the allowed account cuts off old passes", async () => {
  fakeInternet();
  const env = makeEnv();
  const token = await signIn(env);
  env.ALLOWED_GITHUB_ID = "3003";
  assert.equal((await rpc(env, token, "tools/list")).status, 403);
});

test("a missing or odd setting never lets anyone in", async () => {
  for (const allowed of [undefined, "", "abc"]) {
    for (const id of [undefined, "", "abc", "undefined"]) assert.equal(await isOwner({ signIn: "github", id }, { ALLOWED_GITHUB_ID: allowed, GITHUB_CLIENT_ID: "a", GITHUB_CLIENT_SECRET: "b" } as never), false);
  }
});

test("GitHub's reply only works in the browser that started it", async () => {
  fakeInternet();
  const env = makeEnv();
  const approved = await (await startSignIn(env)).approve();
  assert.equal((await comeBackFromGithub(env, approved, "")).status, 400);
});

test("the Allow button can't be pressed from another site", async () => {
  fakeInternet();
  assert.equal((await (await startSignIn(makeEnv())).approve("")).status, 400);
});

test("Deny gives no access", async () => {
  fakeInternet();
  const denied = await (await startSignIn(makeEnv())).approve(undefined, "deny");
  assert.equal(new URL(denied.headers.get("location") ?? "").searchParams.get("error"), "access_denied");
});

test("the sign-in page can't be framed and escapes the app's name", async () => {
  fakeInternet();
  const { consent, consentHtml } = await startSignIn(makeEnv());
  assert.match(consent.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.ok(!consentHtml.includes("<b>Claude"));
});

test("GitHub is asked for no extra permissions, and its token isn't stored", async () => {
  fakeInternet();
  const env = makeEnv();
  const approved = await (await startSignIn(env)).approve();
  assert.equal(new URL(approved.headers.get("location") ?? "").searchParams.get("scope"), null);
  await comeBackFromGithub(env, approved);
  assert.ok(![...env.OAUTH_KV.store.values()].join().includes("github-token"));
});

test("other pages don't exist", async () => {
  fakeInternet();
  assert.equal((await send(makeEnv(), "/")).status, 404);
});

test("a GitHub problem is explained without revealing the secret", async () => {
  fakeInternet({ githubToken: { error: "incorrect_client_credentials" } });
  const env = makeEnv();
  const back = await comeBackFromGithub(env, await (await startSignIn(env)).approve());
  const text = await back.text();
  assert.equal(back.status, 502);
  assert.match(text, /incorrect_client_credentials/);
  assert.ok(!text.includes(env.GITHUB_CLIENT_SECRET));
});
