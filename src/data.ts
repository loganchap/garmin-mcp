// Turns Garmin's large records into short rows, keeping only what the tools need.
// Location, names and account IDs are left out on purpose.
import type { GarminClient } from "./garmin.ts";

export type Row = Record<string, unknown>;

const DAY_MS = 86_400_000;

export const todayIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
export const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / DAY_MS + 1;

export const at = (row: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>((value, key) => (value && typeof value === "object" ? (value as Row)[key] : undefined), row);
export const round = (value: number, places = 1) => Number(value.toFixed(places));
/** Divide a number into another unit. Anything that isn't a number is left out. */
export const per = (value: unknown, size: number, places = 1) => (typeof value === "number" ? round(value / size, places) : undefined);
export const hours = (seconds: unknown) => per(seconds, 3600, 2);
/** Garmin sometimes sends an empty record where a list belongs. */
export const list = (value: unknown): Row[] => (Array.isArray(value) ? value : []);
/** Drop what Garmin didn't record, so answers stay short. */
export const compact = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null && value !== undefined));

export async function getDays(garmin: GarminClient, startDate: string, endDate: string): Promise<Row[]> {
  const result = await garmin.get<{ data?: Row[] }>("/usersummary-service/v2/dailysummaries", { startDate, endDate });
  return (result?.data ?? []).map((day) => {
    // Garmin sends -1 or nothing for stress without all-day wear, such as a
    // workout recorded with only a chest strap. Its resting heart rate is wrong on those days (8 or 96),
    // so leave both out.
    const stress = at(day, "stress", "avgLevel");
    const wornEnough = typeof stress === "number" && stress >= 0;
    const wellness = (...keys: string[]) => (wornEnough ? at(day, ...keys) : undefined);
    const stressMinutes = (level: string) => (wornEnough ? per(at(day, "stress", `${level}DurationInMillis`), 60_000, 0) : undefined);
    return compact({
      date: day.calendarDate,
      restingHeartRate: wellness("heartRate", "restingValue"),
      lowestHeartRate: wellness("heartRate", "minValue"),
      highestHeartRate: wellness("heartRate", "maxValue"),
      bodyBatteryHigh: at(day, "bodyBattery", "maxValue"),
      bodyBatteryLow: at(day, "bodyBattery", "minValue"),
      bodyBatteryCharged: at(day, "bodyBattery", "chargedValue"),
      bodyBatteryDrained: at(day, "bodyBattery", "drainedValue"),
      averageStress: wornEnough ? stress : undefined,
      highestStress: wellness("stress", "maxLevel"),
      restMinutes: stressMinutes("rest"),
      lowStressMinutes: stressMinutes("lowStress"),
      mediumStressMinutes: stressMinutes("mediumStress"),
      highStressMinutes: stressMinutes("highStress"),
      averageBreathingRate: wellness("respiration", "avgValue"),
      lowestBreathingRate: wellness("respiration", "minValue"),
      highestBreathingRate: wellness("respiration", "maxValue"),
      averageBloodOxygen: at(day, "pulseOx", "avgValue"),
      lowestBloodOxygen: at(day, "pulseOx", "minValue"),
      steps: at(day, "movement", "steps", "value"),
      stepGoal: at(day, "movement", "steps", "goal"),
      walkingDistanceKm: per(at(day, "movement", "steps", "distanceInMeters"), 1000, 2),
      floorsClimbed: at(day, "movement", "floorsAscended", "value"),
      activeCalories: at(day, "calories", "burnedActive"),
      restingCalories: at(day, "calories", "burnedResting"),
      totalCalories: at(day, "calories", "burnedTotal"),
      moderateMinutes: at(day, "intensityMinutes", "moderate"),
      vigorousMinutes: at(day, "intensityMinutes", "vigorous"),
      weeklyIntensityGoal: at(day, "intensityMinutes", "goal"),
    });
  });
}

export async function getSleep(garmin: GarminClient, startDate: string, endDate: string): Promise<Row[]> {
  const nights = await garmin.get<Row[]>("/sleep-service/sleep/dailySleepSummariesByDate", { startDate, endDate });
  return (nights ?? []).map((night) => compact({
    date: night.calendarDate,
    fellAsleep: localTime(night.sleepStartTimestampLocal),
    wokeUp: localTime(night.sleepEndTimestampLocal),
    sleepHours: hours(night.sleepTimeSeconds),
    deepHours: hours(night.deepSleepSeconds),
    lightHours: hours(night.lightSleepSeconds),
    remHours: hours(night.remSleepSeconds),
    awakeHours: hours(night.awakeSleepSeconds),
    sleepScore: at(night, "sleepScores", "overall", "value"),
    averageHeartRate: night.avgHeartRate,
    averageStress: night.avgSleepStress,
    timesAwake: night.awakeCount,
    napHours: hours(night.napTimeSeconds),
    // Garmin's document doesn't name the unit here, but its matching baseline field is in minutes.
    sleepNeedMinutes: at(night, "sleepNeed", "actual"),
    averageBreathingRate: night.averageRespirationValue,
    lowestBreathingRate: night.lowestRespirationValue,
    highestBreathingRate: night.highestRespirationValue,
    breathingDisruption: night.breathingDisruptionSeverity,
    averageBloodOxygen: night.averageSpO2Value,
    lowestBloodOxygen: night.lowestSpO2Value,
  }));
}

export async function getHrv(garmin: GarminClient, startDate: string, endDate: string): Promise<Row[]> {
  const result = await garmin.get<{ hrvSummaries?: Row[] }>(`/hrv-service/hrv/daily/${startDate}/${endDate}`);
  return (result?.hrvSummaries ?? []).map((night) => compact({
    date: night.calendarDate,
    lastNightAverage: night.lastNightAvg,
    lastNightBestFiveMinutes: night.lastNight5MinHigh,
    sevenDayAverage: night.weeklyAvg,
    status: night.status,
    baseline: night.baseline,
  }));
}

export async function getActivities(garmin: GarminClient, startDate: string, endDate: string, limit: number): Promise<Row[]> {
  const activities = await garmin.get<Row[]>("/activitylist-service/activities/search/activities", { startDate, endDate, limit });
  return (activities ?? []).map((activity) => compact({
    activityId: activity.activityId,
    start: activity.startTimeLocal,
    type: at(activity, "activityType", "typeKey"),
    minutes: typeof activity.duration === "number" ? round(activity.duration / 60) : undefined,
    distanceKm: typeof activity.distance === "number" ? round(activity.distance / 1000, 2) : undefined,
    elevationGainMeters: activity.elevationGain,
    averageHeartRate: activity.averageHR,
    maxHeartRate: activity.maxHR,
    aerobicEffect: activity.aerobicTrainingEffect,
    anaerobicEffect: activity.anaerobicTrainingEffect,
    trainingLoad: activity.activityTrainingLoad,
    trainingFocus: activity.trainingEffectLabel,
    calories: activity.calories,
    heartRateZoneMinutes: zoneMinutes(activity),
    moderateMinutes: activity.moderateIntensityMinutes,
    vigorousMinutes: activity.vigorousIntensityMinutes,
    bodyBatteryChange: activity.differenceBodyBattery,
    averageBreathingRate: activity.avgRespirationRate,
    averageSpeedKmh: typeof activity.averageSpeed === "number" ? round(activity.averageSpeed * 3.6, 2) : undefined,
    steps: activity.steps,
    runCadence: activity.averageRunningCadenceInStepsPerMinute,
    bikeCadence: activity.averageBikingCadenceInRevPerMinute,
    averagePowerWatts: activity.avgPower,
    vo2Max: activity.vO2MaxValue,
    personalRecord: activity.pr === true || activity.isPR === true || undefined,
    exercises: exercises(activity),
  }));
}

/** Minutes in heart rate zones 1 to 5, in order. */
function zoneMinutes(activity: Row): number[] | undefined {
  const zones = [1, 2, 3, 4, 5].map((zone) => per(activity[`hrTimeInZone_${zone}`], 60));
  return zones.some((minutes) => minutes !== undefined) ? zones.map((minutes) => minutes ?? 0) : undefined;
}

/** Strength sets, grouped by exercise. Garmin sends weights in grams. */
function exercises(activity: Row): Row[] | undefined {
  const sets = activity.summarizedExerciseSets;
  if (!Array.isArray(sets) || sets.length === 0) return undefined;
  return (sets as Row[]).map((set) =>
    compact({ exercise: set.subCategory ?? set.category, sets: set.sets, reps: set.reps, maxWeightKg: per(set.maxWeight, 1000), volumeKg: per(set.volume, 1000) }),
  );
}

/** Garmin writes local clock times as if they were UTC, as a number or as text. */
function localTime(value: unknown): string | undefined {
  const time = typeof value === "number" ? new Date(value).toISOString() : typeof value === "string" ? value : undefined;
  return time?.slice(0, 16).replace("T", " ");
}

/** Compare one day with the average of the days before it. */
export function compare(rows: Row[], field: string, date: string, options: { tolerance: number; higherIsBetter: boolean }) {
  const numbers = (list: Row[]) => list.map((row) => row[field]).filter((value) => typeof value === "number");
  const today = numbers(rows.filter((row) => row.date === date))[0];
  const earlier = numbers(rows.filter((row) => String(row.date) < date));
  // Fewer than 5 earlier days isn't enough to call anything normal.
  if (today === undefined || earlier.length < 5) return { today, usualDays: earlier.length, verdict: "not enough data" };
  const usual = earlier.reduce((sum, value) => sum + value, 0) / earlier.length;
  const change = today - usual;
  const better = options.higherIsBetter ? change > 0 : change < 0;
  const verdict = Math.abs(change) <= options.tolerance * usual ? "about usual" : better ? "better than usual" : "worse than usual";
  return { today, usual: round(usual), change: round(change), usualDays: earlier.length, verdict };
}

export async function getRecovery(garmin: GarminClient, date: string) {
  const start = addDays(date, -14);
  const [hrv, days, sleep, activities] = await Promise.all([
    getHrv(garmin, start, date),
    getDays(garmin, start, date),
    getSleep(garmin, start, date),
    getActivities(garmin, addDays(date, -6), date, 50),
  ]);
  const total = (field: string) => round(activities.reduce((sum, row) => sum + (typeof row[field] === "number" ? row[field] : 0), 0));
  return {
    date,
    note: "This server's own comparison with your previous 14 days. It is not Garmin's Training Readiness or medical advice.",
    hrv: compare(hrv, "lastNightAverage", date, { tolerance: 0.1, higherIsBetter: true }),
    restingHeartRate: compare(days, "restingHeartRate", date, { tolerance: 0.05, higherIsBetter: false }),
    sleepHours: compare(sleep, "sleepHours", date, { tolerance: 0.1, higherIsBetter: true }),
    bodyBatteryHigh: days.find((row) => row.date === date)?.bodyBatteryHigh,
    lastSevenDays: { activities: activities.length, minutes: total("minutes"), trainingLoad: total("trainingLoad") },
  };
}
