// The newer tools, checked against made-up answers shaped like Garmin's published API document.
import assert from "node:assert/strict";
import { test } from "node:test";
import { callTool, fakeInternet, makeEnv, signIn } from "./helpers.ts";

const PRIVATE = { userProfilePK: 987654, userProfilePk: 987654, ownerId: 987654, ownerFullName: "Test Person", activityName: "Secret Trail", locationName: "Secret Town", startLatitude: 1.23, startLongitude: 4.56, endLatitude: 1.23, deviceId: 987654 };
const at = (time: string) => Date.parse(`2026-01-05T${time}Z`);

const answers: [RegExp, unknown][] = [
  [/dailysummaries/, { data: [{ ...PRIVATE, calendarDate: "2026-01-05", heartRate: { restingValue: 50, minValue: 45, maxValue: 170 }, stress: { avgLevel: 25, maxLevel: 90, restDurationInMillis: 3_600_000 }, respiration: { avgValue: 14, minValue: 9, maxValue: 20 }, pulseOx: { avgValue: 95, minValue: 88 }, movement: { steps: { value: 9000, goal: 8000, distanceInMeters: 7123 }, floorsAscended: { value: 6 } }, calories: { burnedActive: 700, burnedResting: 1900, burnedTotal: 2600 }, intensityMinutes: { moderate: null } }] }],
  [/dailySleepSummaries/, [{ ...PRIVATE, calendarDate: "2026-01-05", sleepTimeSeconds: 27000, sleepStartTimestampLocal: Date.UTC(2026, 0, 4, 22, 30), averageRespirationValue: 13, averageSpO2Value: 94, awakeCount: null, sleepNeed: { ...PRIVATE, actual: 480 } }]],
  [/search\/activities/, [{ ...PRIVATE, activityId: 555, startTimeLocal: "2026-01-05 08:00:00", activityType: { typeKey: "strength_training" }, hrTimeInZone_1: 60, hrTimeInZone_2: 120, hrTimeInZone_5: 30, averageSpeed: 2.5, summarizedExerciseSets: [{ category: "BENCH_PRESS", subCategory: null, sets: 3, reps: 24, maxWeight: 80000, volume: 1920000 }] }]],
  [/activity\/555\/workouts/, [{ workoutName: "Secret Plan", steps: [{ name: "Secret step", notes: "Secret note", intensity: "ACTIVE", durationType: "REPS", durationValue: 8, exerciseName: "BENCH_PRESS", exerciseWeightValue: 80 }] }]],
  [/activity\/555$/, { ...PRIVATE, activityTypeDTO: { typeKey: "strength_training" }, metadataDTO: { userInfoDto: { fullname: "Test Person" } }, summaryDTO: { ...PRIVATE, startTimeLocal: "2026-01-05T08:00:00.0", recoveryHeartRate: 31, directWorkoutRpe: 70, startTimeGMTDoubleValue: 987654, diveAlert: "Secret", avgPower: null }, splitSummaries: [{ ...PRIVATE, splitType: "INTERVAL_ACTIVE", averageHR: 140 }] }],
  [/maxmet/, [{ generic: { calendarDate: "2025-06-01", vo2MaxValue: 48, vo2MaxPreciseValue: 47.6 }, cycling: null }]],
  [/weight\/range/, { dailyWeightSummaries: [{ summaryDate: "2026-01-05", allWeightMetrics: [{ ...PRIVATE, samplePk: 987654, calendarDate: "2026-01-05", weight: 80123, bmi: 24.12, bodyFat: null, boneMass: 3400 }] }], previousDateWeight: { calendarDate: "2025-01-01", weight: 79.5 } }],
  [/weightgoal/, { userGoals: [{ goalName: "Secret", goalValue: 78000 }] }],
  [/fitnessage/, { chronologicalAge: 40, fitnessAge: 35.42, components: { rhr: { value: 50, targetValue: 45, potentialAge: 34, stale: false } } }],
  [/heartRateZones/, [{ ...PRIVATE, sport: "DEFAULT", trainingMethod: "HR_MAX", zone1Floor: 95, zone2Floor: 114, zone3Floor: 133, zone4Floor: 152, zone5Floor: 171, maxHeartRateUsed: 190 }]],
  [/hydration/, [{ userId: 987654, calendarDate: "2026-01-05", valueInML: 1500.4, goalInML: 2800, sweatLossInML: 600 }]],
  [/food\/logs/, { mealDate: "2026-01-05", dailyNutritionContent: { calories: 500, protein: 30 }, dailyNutritionGoals: { calories: 2500 }, mealDetails: [{ meal: { mealName: "Lunch" }, mealNutritionContent: { calories: 500 }, loggedFoods: [{ logId: "987654", servingQty: 2, foodMetaData: { foodName: "Toast" }, nutritionContent: { calories: 250, fiber: 3 } }] }, { meal: { mealName: "Dinner" }, loggedFoods: [] }] }],
  [/wellnessactivity/, [{ ...PRIVATE, notes: "Secret", calendarDate: { localDate: "2026-01-05" }, wellnessActivityType: "HEALTH_MONITORING", summaryTypeDataList: [{ summaryType: "RMSSD_HRV", avgValue: 61.23, minValue: null, maxValue: null }] }]],
  [/dailyHeartRate/, { ...PRIVATE, heartRateValueDescriptors: [{ index: 0, key: "timestamp" }, { index: 1, key: "heartrate" }], heartRateValues: [[at("15:01:00"), 60], [at("15:05:00"), 80], [at("15:10:00"), null], [at("15:16:00"), 90]] }],
  // Body Battery puts another column between the time and the level.
  [/bodyBattery/, [{ bodyBatteryValueDescriptorDTOList: [{ bodyBatteryValueDescriptorIndex: 0, bodyBatteryValueDescriptorKey: "timestamp" }, { bodyBatteryValueDescriptorIndex: 2, bodyBatteryValueDescriptorKey: "bodyBatteryLevel" }], bodyBatteryValuesArray: [[at("15:00:00"), "MEASURED", 70], [at("15:59:00"), "MEASURED", 62]] }]],
  [/hrv\/2026/, { hrvReadings: [{ hrvValue: 55, readingTimeGMT: "2026-01-05T09:02:00.0" }] }],
  [/spo2acclimation/, { spO2HourlyAveragesDescriptorList: [{ spo2ValueDescIndex: 0, spo2ValueDescKey: "timestamp" }, { spo2ValueDescIndex: 1, spo2ValueDescKey: "spo2Level" }], spO2HourlyAverages: [[at("09:00:00"), 95], [at("10:00:00"), -1]] }],
];
const garmin = (url: URL) => {
  const answer = answers.find(([path]) => path.test(url.pathname));
  return answer ? Response.json(answer[1]) : new Response("{}", { status: 404 });
};

const ranges = { startDate: "2026-01-01", endDate: "2026-01-07" };
const day = { date: "2026-01-05" };
const requests: [string, object][] = [
  ["get_daily_stats", ranges], ["get_sleep", ranges], ["get_activities", ranges], ["get_activity_details", { activityId: 555 }], ["get_vo2_max", ranges], ["get_weight", ranges],
  ["get_fitness_age", day], ["get_heart_rate_zones", {}], ["get_hydration", ranges], ["get_food_log", day], ["get_health_snapshots", ranges],
  ...["heart_rate", "body_battery", "hrv", "blood_oxygen"].map((measure): [string, object] => ["get_day_timeline", { measure, ...day }]),
];

async function ask(name: string, args: object, answer: (url: URL) => Response = garmin) {
  const calls = fakeInternet({ garmin: answer });
  const env = makeEnv();
  const result = await callTool(env, await signIn(env), name, args);
  return { ...result, calls, json: result.text.startsWith("{") || result.text.startsWith("[") ? JSON.parse(result.text) : undefined };
}

test("daily stats, sleep and activities carry the added fields", async () => {
  assert.deepEqual((await ask("get_daily_stats", ranges)).json, [{
    date: "2026-01-05", restingHeartRate: 50, lowestHeartRate: 45, highestHeartRate: 170, averageStress: 25, highestStress: 90, restMinutes: 60,
    averageBreathingRate: 14, lowestBreathingRate: 9, highestBreathingRate: 20, averageBloodOxygen: 95, lowestBloodOxygen: 88,
    steps: 9000, stepGoal: 8000, walkingDistanceKm: 7.12, floorsClimbed: 6, activeCalories: 700, restingCalories: 1900, totalCalories: 2600,
  }]);
  assert.deepEqual((await ask("get_sleep", ranges)).json, [{ date: "2026-01-05", fellAsleep: "2026-01-04 22:30", sleepHours: 7.5, sleepNeedMinutes: 480, averageBreathingRate: 13, averageBloodOxygen: 94 }]);
  assert.deepEqual((await ask("get_activities", ranges)).json, [{
    activityId: 555, start: "2026-01-05 08:00:00", type: "strength_training", heartRateZoneMinutes: [1, 2, 0, 0, 0.5], averageSpeedKmh: 9,
    exercises: [{ exercise: "BENCH_PRESS", sets: 3, reps: 24, maxWeightKg: 80, volumeKg: 1920 }],
  }]);
});

test("activity details keep measurements and planned steps, not names", async () => {
  assert.deepEqual((await ask("get_activity_details", { activityId: 555 })).json, {
    activityId: 555, start: "2026-01-05T08:00:00.0", type: "strength_training", summary: { recoveryHeartRate: 31, directWorkoutRpe: 70 },
    splits: [{ splitType: "INTERVAL_ACTIVE", averageHR: 140 }],
    plannedSteps: [{ intensity: "ACTIVE", durationType: "REPS", durationValue: 8, exercise: "BENCH_PRESS", weightKg: 80 }],
  });
});

test("body measurements and logs", async () => {
  assert.deepEqual((await ask("get_vo2_max", ranges)).json, [{ date: "2025-06-01", sport: "running or walking", vo2Max: 47.6 }]);
  assert.deepEqual((await ask("get_weight", ranges)).json, {
    measurements: [{ date: "2026-01-05", weightKg: 80.12, bmi: 24.1, boneMassKg: 3.4 }], lastBeforeRange: { date: "2025-01-01", weightKg: 79.5 }, goalKg: 78,
  });
  assert.deepEqual((await ask("get_fitness_age", day)).json, { fitnessAge: 35.4, actualAge: 40, basedOn: { rhr: { value: 50, target: 45, fitnessAgeAtTarget: 34 } } });
  assert.deepEqual((await ask("get_heart_rate_zones", {})).json, [{ sport: "DEFAULT", basedOn: "HR_MAX", zoneStartsAt: [95, 114, 133, 152, 171], maxHeartRate: 190 }]);
  assert.deepEqual((await ask("get_hydration", ranges)).json, [{ date: "2026-01-05", drankMl: 1500, goalMl: 2800, sweatLossMl: 600 }]);
  assert.deepEqual((await ask("get_food_log", day)).json, {
    date: "2026-01-05", total: { calories: 500, proteinGrams: 30 }, goal: { calories: 2500 },
    meals: [{ meal: "Lunch", total: { calories: 500 }, foods: [{ food: "Toast", servings: 2, perServing: { calories: 250, fiberGrams: 3 } }] }],
  });
  assert.deepEqual((await ask("get_health_snapshots", ranges)).json, [{ date: "2026-01-05", type: "HEALTH_MONITORING", readings: [{ measure: "RMSSD_HRV", average: 61.2 }] }]);
});

test("a day's timeline is grouped and in local time", async () => {
  const rows = async (measure: string) => (await ask("get_day_timeline", { measure, ...day })).json.rows;
  assert.deepEqual(await rows("heart_rate"), [{ time: "2026-01-05 08:00", average: 70, low: 60, high: 80 }, { time: "2026-01-05 08:15", average: 90 }]);
  assert.deepEqual(await rows("body_battery"), [{ time: "2026-01-05 08:00", average: 66, low: 62, high: 70 }]);
  assert.deepEqual(await rows("hrv"), [{ time: "2026-01-05 02:00", average: 55 }]);
  assert.deepEqual(await rows("blood_oxygen"), [{ time: "2026-01-05 02:00", average: 95 }]);
});

test("no tool leaks a name, place or account ID, and every one only reads", async () => {
  for (const [name, args] of requests) {
    const { text, isError, calls } = await ask(name, args);
    assert.equal(isError, false, name);
    assert.doesNotMatch(text, /Secret|Person|1\.23|4\.56|987654/, name);
    assert.ok(calls.filter((c) => c.url.host.includes("garmin.com") && !c.url.pathname.endsWith("/token")).every((c) => c.method === "GET"), name);
  }
});

test("nothing recorded gives a clear answer, not an error", async () => {
  const empties = [() => new Response(null, { status: 204 }), () => Response.json({})];
  for (const empty of empties) {
    for (const [name, args] of requests.filter(([name]) => !["get_activity_details", "get_daily_stats", "get_sleep", "get_activities"].includes(name))) {
      const { text, isError } = await ask(name, args, empty);
      assert.deepEqual({ text, isError }, { text: "Garmin has no data for that.", isError: false }, name);
    }
  }
});

test("slow-changing measures look back a year, and no further", async () => {
  const { calls } = await ask("get_vo2_max", { endDate: "2026-12-30" });
  assert.ok(calls.some((c) => c.url.pathname.endsWith("/2026-01-01/2026-12-30")));
  assert.match((await ask("get_weight", { startDate: "2025-01-01", endDate: "2026-12-30" })).text, /364 or fewer/);
});
