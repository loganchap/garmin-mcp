// A closer look at one day or one workout.
import { at, compact, list, per, round, type Row } from "./data.ts";
import type { GarminClient } from "./garmin.ts";

export const MEASURES = ["heart_rate", "body_battery", "hrv", "blood_oxygen"] as const;
export type Measure = (typeof MEASURES)[number];

/** One measure through one day. Readings are grouped so the answer stays short. */
export async function getDayTimeline(garmin: GarminClient, measure: Measure, date: string, timeZone: string) {
  if (measure === "heart_rate") {
    const day = await garmin.get<Row>("/wellness-service/wellness/dailyHeartRate", { date });
    return timeline(measure, date, timeZone, 15, columns(day?.heartRateValues, day?.heartRateValueDescriptors, "heartrate"));
  }
  if (measure === "body_battery") {
    // 24 chunks asks Garmin for the lowest and highest reading of each hour.
    const days = await garmin.get<Row[]>("/wellness-service/wellness/bodyBattery/reports/daily", { startDate: date, endDate: date, chunks: 24 });
    const day = list(days)[0];
    return timeline(measure, date, timeZone, 60, columns(day?.bodyBatteryValuesArray, day?.bodyBatteryValueDescriptorDTOList, "bodybatterylevel"));
  }
  if (measure === "hrv") {
    const night = await garmin.get<{ hrvReadings?: Row[] }>(`/hrv-service/hrv/${date}`);
    return timeline(measure, date, timeZone, 30, list(night?.hrvReadings).map((row) => [row.readingTimeGMT, row.hrvValue]));
  }
  const day = await garmin.get<Row>(`/wellness-service/wellness/daily/spo2acclimation/${date}`);
  return timeline(measure, date, timeZone, 60, columns(day?.spO2HourlyAverages, day?.spO2HourlyAveragesDescriptorList, "spo2level"));
}

/**
 * Garmin sends readings as bare lists, plus a second list naming each column.
 * Time comes first and the value second unless the names say otherwise.
 */
function columns(values: unknown, descriptors: unknown, name: string): [unknown, unknown][] {
  const find = (wanted: string, fallback: number) => {
    for (const descriptor of list(descriptors)) {
      const entries = Object.entries(descriptor);
      const key = entries.find(([field]) => /key$/i.test(field))?.[1];
      const index = entries.find(([field]) => /index$/i.test(field))?.[1];
      if (typeof key === "string" && key.toLowerCase() === wanted && typeof index === "number") return index;
    }
    return fallback;
  };
  const time = find("timestamp", 0);
  const value = find(name, 1);
  return ((Array.isArray(values) ? values : []) as unknown[][]).map((row) => [row[time], row[value]]);
}

function timeline(measure: Measure, date: string, timeZone: string, minutes: number, readings: [unknown, unknown][]) {
  const size = minutes * 60_000;
  const groups = new Map<number, number[]>();
  for (const [when, value] of readings) {
    // Text times are UTC, but Garmin leaves off the Z.
    const time = typeof when === "number" ? when : typeof when === "string" ? Date.parse(/Z$/.test(when) ? when : `${when}Z`) : NaN;
    // Zero and below mean "couldn't measure".
    if (Number.isNaN(time) || typeof value !== "number" || value <= 0) continue;
    const start = Math.floor(time / size) * size;
    const group = groups.get(start);
    if (group) group.push(value);
    else groups.set(start, [value]);
  }
  if (!groups.size) return undefined;
  const clock = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" });
  const rows = [...groups].sort(([a], [b]) => a - b).map(([start, values]) => {
    const average = round(values.reduce((sum, value) => sum + value, 0) / values.length);
    const row = { time: clock.format(start), average };
    return values.length > 1 ? { ...row, low: Math.min(...values), high: Math.max(...values) } : row;
  });
  return { measure, date, minutesPerRow: minutes, rows };
}

const PRIVATE = /latitude|longitude|gmt|id$|pk$/i;
const LABELS = new Set(["trainingEffectLabel", "aerobicTrainingEffectMessage", "anaerobicTrainingEffectMessage", "splitType"]);

/** Keep every measurement Garmin sent. Text is dropped unless it's a known label, so names and places can't slip through. */
const measurements = (row: unknown): Row =>
  Object.fromEntries(
    Object.entries((row ?? {}) as Row).flatMap(([key, value]): [string, unknown][] => {
      if (typeof value === "number") return PRIVATE.test(key) ? [] : [[key, round(value, 2)]];
      return typeof value === "string" && LABELS.has(key) ? [[key, value]] : [];
    }),
  );

export async function getActivityDetails(garmin: GarminClient, activityId: number) {
  const [activity, workouts] = await Promise.all([
    garmin.get<Row>(`/activity-service/activity/${activityId}`),
    // Only planned workouts have steps. Losing them shouldn't lose the rest.
    garmin.get<Row[]>(`/activity-service/activity/${activityId}/workouts`).catch(() => null),
  ]);
  if (!activity) return undefined;
  const splits = list(activity.splitSummaries).map(measurements);
  const steps = list(workouts).flatMap((workout) => list(workout.steps).map(plannedStep));
  return compact({
    activityId,
    start: at(activity, "summaryDTO", "startTimeLocal"),
    type: at(activity, "activityTypeDTO", "typeKey"),
    summary: measurements(activity.summaryDTO),
    splits: splits.length ? splits : undefined,
    plannedSteps: steps.length ? steps : undefined,
  });
}

/** Step names and notes are the user's own words, so they stay out. */
const plannedStep = (step: Row) =>
  compact({
    intensity: step.intensity,
    durationType: step.durationType,
    durationValue: step.durationValue,
    targetType: step.targetType,
    targetValue: step.targetValue,
    targetLow: step.targetValueLow,
    targetHigh: step.targetValueHigh,
    exercise: step.exerciseName ?? step.exerciseCategory,
    weightKg: per(step.exerciseWeightValue, 1),
  });
