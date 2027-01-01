import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "../src/data.ts";
import { callTool, fakeInternet, makeEnv, rpc, signIn } from "./helpers.ts";

const days = Array.from({ length: 15 }, (_, i) => `2026-01-${String(i + 1).padStart(2, "0")}`);
const last = (i: number) => i === days.length - 1;

function garmin(url: URL): Response {
  const path = url.pathname;
  if (path.startsWith("/hrv-service")) {
    return Response.json({ userProfilePk: 99, hrvSummaries: days.map((d, i) => ({ calendarDate: d, lastNightAvg: last(i) ? 40 : 60, weeklyAvg: 58, status: "BALANCED" })) });
  }
  if (path.startsWith("/usersummary-service")) {
    return Response.json({ data: days.map((d, i) => ({ calendarDate: d, userProfilePk: 99, heartRate: { restingValue: last(i) ? 58 : 50 }, bodyBattery: { maxValue: 80, minValue: 20 }, stress: { avgLevel: 25 } })) });
  }
  if (path.startsWith("/sleep-service")) {
    return Response.json(days.map((d) => ({ calendarDate: d, userProfilePK: 99, sleepTimeSeconds: 27000, sleepScores: { overall: { value: 82 } } })));
  }
  return Response.json([
    { startTimeLocal: "2026-01-14 08:00:00", activityName: "Secret Trail", ownerFullName: "Test Person", startLatitude: 1.23, startLongitude: 4.56, activityType: { typeKey: "running" }, duration: 1800, distance: 5000, averageHR: 150, activityTrainingLoad: 90 },
  ]);
}
const ranges = { startDate: "2026-01-01", endDate: "2026-01-15" };

test("only the read-only tools are offered", async () => {
  fakeInternet();
  const env = makeEnv();
  const { body } = await rpc(env, await signIn(env), "tools/list");
  const tools = body.result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "get_activities", "get_activity_details", "get_daily_stats", "get_day_timeline", "get_fitness_age", "get_food_log", "get_health_snapshots",
    "get_heart_rate_zones", "get_hrv", "get_hydration", "get_recovery_summary", "get_sleep", "get_vo2_max", "get_weight",
  ]);
  assert.ok(tools.every((t) => t.annotations.readOnlyHint));
});

test("each tool returns its data", async () => {
  fakeInternet({ garmin });
  const env = makeEnv();
  const token = await signIn(env);
  const read = async (name: string) => JSON.parse((await callTool(env, token, name, ranges)).text);
  assert.equal((await read("get_sleep"))[0].sleepHours, 7.5);
  assert.equal((await read("get_sleep"))[0].sleepScore, 82);
  assert.equal((await read("get_hrv"))[0].lastNightAverage, 60);
  assert.equal((await read("get_daily_stats"))[0].restingHeartRate, 50);
  assert.equal((await read("get_daily_stats"))[0].bodyBatteryHigh, 80);
  assert.equal((await read("get_activities"))[0].distanceKm, 5);
});

test("location, names and account IDs never leave the server", async () => {
  fakeInternet({ garmin });
  const env = makeEnv();
  const token = await signIn(env);
  for (const name of ["get_sleep", "get_hrv", "get_daily_stats", "get_activities"]) {
    assert.doesNotMatch((await callTool(env, token, name, ranges)).text, /Secret|Person|1\.23|4\.56|99/);
  }
});

test("Garmin data is only ever read, and the key only goes to Garmin", async () => {
  const calls = fakeInternet({ garmin });
  const env = makeEnv();
  await callTool(env, await signIn(env), "get_recovery_summary", { date: "2026-01-15" });
  const toGarmin = calls.filter((c) => c.url.host === "personal.connectapi.garmin.com");
  assert.deepEqual(toGarmin.filter((c) => c.method !== "GET").map((c) => c.url.pathname), ["/personalapitoken-service/personal-api/personal-api-key/token"]);
  assert.ok(calls.filter((c) => c.authorization?.includes("test-only-key")).every((c) => toGarmin.includes(c)));
});

test("the stored Garmin token is encrypted and reused", async () => {
  const calls = fakeInternet({ garmin });
  const env = makeEnv();
  const token = await signIn(env);
  await callTool(env, token, "get_sleep", ranges);
  await callTool(env, token, "get_sleep", ranges);
  assert.equal(calls.filter((c) => c.url.pathname.endsWith("/token")).length, 1);
  assert.ok(![...env.OAUTH_KV.store.values()].join().includes("garmin-token"));
});

test("an expired Garmin token is replaced once", async () => {
  let first = true;
  const calls = fakeInternet({ garmin: (url) => (first ? ((first = false), new Response("", { status: 401 })) : garmin(url)) });
  const env = makeEnv();
  assert.equal((await callTool(env, await signIn(env), "get_sleep", ranges)).isError, false);
  assert.equal(calls.filter((c) => c.url.pathname.endsWith("/personal-api-key/token")).length, 2);
});

test("recovery summary compares with the earlier days", async () => {
  fakeInternet({ garmin });
  const env = makeEnv();
  const result = JSON.parse((await callTool(env, await signIn(env), "get_recovery_summary", { date: "2026-01-15" })).text);
  assert.deepEqual(result.hrv, { today: 40, usual: 60, change: -20, usualDays: 14, verdict: "worse than usual" });
  assert.equal(result.restingHeartRate.verdict, "worse than usual");
  assert.equal(result.sleepHours.verdict, "about usual");
  assert.match(result.note, /not Garmin's Training Readiness/);
});

test("too little history gives no verdict", () => {
  const rows = [{ date: "2026-01-01", x: 50 }, { date: "2026-01-02", x: 60 }];
  assert.equal(compare(rows, "x", "2026-01-02", { tolerance: 0.1, higherIsBetter: true }).verdict, "not enough data");
});

test("bad dates and long ranges are refused before asking Garmin", async () => {
  const calls = fakeInternet({ garmin });
  const env = makeEnv();
  const token = await signIn(env);
  assert.match((await callTool(env, token, "get_sleep", { startDate: "2026-01-01", endDate: "2026-03-01" })).text, /31 or fewer/);
  assert.match((await callTool(env, token, "get_sleep", { startDate: "2026-01-09", endDate: "2026-01-01" })).text, /on or before/);
  assert.equal(calls.filter((c) => c.url.host.includes("garmin.com")).length, 0);
});

test("clear messages when Garmin isn't connected, is limiting, or has no data", async () => {
  const env = makeEnv({ GARMIN_API_KEY: undefined });
  fakeInternet({ garmin });
  assert.match((await callTool(env, await signIn(env), "get_sleep", ranges)).text, /isn't connected yet/);
  const env2 = makeEnv();
  fakeInternet({ garmin: () => new Response("", { status: 429 }) });
  assert.match((await callTool(env2, await signIn(env2), "get_sleep", ranges)).text, /limiting requests/);
  const env3 = makeEnv();
  fakeInternet({ garmin: () => new Response(null, { status: 204 }) });
  assert.match((await callTool(env3, await signIn(env3), "get_sleep", ranges)).text, /no data/);
});

test("resting heart rate and stress are left out when the watch was barely worn", async () => {
  fakeInternet({
    garmin: () =>
      Response.json({
        data: [
          { calendarDate: "2026-01-01", heartRate: { restingValue: 8 }, stress: { avgLevel: -1 } },
          { calendarDate: "2026-01-02", heartRate: { restingValue: 96 } },
          { calendarDate: "2026-01-03", heartRate: { restingValue: 50 }, stress: { avgLevel: 20 } },
        ],
      }),
  });
  const env = makeEnv();
  const rows = JSON.parse((await callTool(env, await signIn(env), "get_daily_stats", ranges)).text);
  assert.deepEqual(rows, [{ date: "2026-01-01" }, { date: "2026-01-02" }, { date: "2026-01-03", restingHeartRate: 50, averageStress: 20 }]);
});
