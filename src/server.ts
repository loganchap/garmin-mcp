// The MCP server: the menu of tools Claude can use. Every tool only reads.
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { addDays, daysBetween, getActivities, getDays, getHrv, getRecovery, getSleep, todayIn } from "./data.ts";
import { getActivityDetails, getDayTimeline, MEASURES } from "./detail.ts";
import type { Env } from "./env.ts";
import { GarminClient, GarminError } from "./garmin.ts";
import { getFitnessAge, getFood, getHydration, getSnapshots, getVo2Max, getWeight, getZones } from "./health.ts";

const MAX_DAYS = 31;
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

const isRealDate = (value: string) => {
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
};
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealDate, "Not a real date");
// Built once, not per request: the free plan allows little processing time.
const rangeOf = (defaultDays: number) =>
  z.object({
    startDate: date.optional().describe(`First day, YYYY-MM-DD. Defaults to ${defaultDays} days ending on endDate.`),
    endDate: date.optional().describe("Last day, YYYY-MM-DD. Defaults to today."),
  });
const WEEK = rangeOf(7);
const YEAR = rangeOf(364);
const DAY = z.object({ date: date.optional().describe("YYYY-MM-DD. Defaults to today.") });
const NOTHING = z.object({});
const TIMELINE = z.object({ measure: z.enum(MEASURES), date: date.optional().describe("YYYY-MM-DD. Defaults to today.") });
const ACTIVITY = z.object({ activityId: z.number().int().positive().describe("activityId from get_activities") });

export function createServer(env: Env) {
  const today = todayIn(env.TIMEZONE);
  const garmin = new GarminClient(env);
  const server = new McpServer(
    { name: "garmin-stats", version: "0.3.0" },
    {
      instructions: `Read-only access to the user's own Garmin data. Today is ${today} (${env.TIMEZONE}). Sleep and HRV are filed under the morning the user woke up. The user often records workouts with only a chest strap and doesn't always wear the watch. On those days expect activities but no sleep, HRV, Body Battery or resting heart rate. That is normal, not an error: say the data is missing and don't guess. A field that is absent wasn't recorded. Weight, water and food only exist if the user logs them. Garmin's Training Readiness and Training Status aren't available here; get_recovery_summary is this server's own comparison, so never present it as Garmin's score.`,
    },
  );

  const rangeTool = (
    name: string,
    title: string,
    description: string,
    load: (start: string, end: string) => Promise<unknown>,
    { schema, defaultDays, maxDays } = { schema: WEEK, defaultDays: 7, maxDays: MAX_DAYS },
  ) =>
    server.registerTool(
      name,
      { title, description: `${description} Up to ${maxDays} days at a time.`, inputSchema: schema, annotations: READ_ONLY },
      ({ startDate, endDate = today }) =>
        safely(async () => {
          const start = startDate ?? addDays(endDate, 1 - defaultDays);
          const days = daysBetween(start, endDate);
          if (days < 1) throw new GarminError("startDate must be on or before endDate.");
          if (days > maxDays) throw new GarminError(`That's ${days} days. Ask for ${maxDays} or fewer at a time.`);
          return load(start, endDate);
        }),
    );

  rangeTool("get_sleep", "Sleep", "Nightly sleep: times, total hours, stages, score, heart rate, stress, breathing rate, blood oxygen, naps and sleep need.", (start, end) =>
    getSleep(garmin, start, end),
  );
  rangeTool("get_hrv", "HRV", "Overnight heart rate variability: last night's average, 7-day average, baseline and status.", (start, end) =>
    getHrv(garmin, start, end),
  );
  rangeTool(
    "get_daily_stats",
    "Daily stats",
    "Daily heart rate (resting, lowest, highest), Body Battery (high, low, charged, drained), stress, breathing rate, blood oxygen, steps, floors, calories and intensity minutes.",
    (start, end) => getDays(garmin, start, end),
  );
  rangeTool(
    "get_activities",
    "Activities",
    "Workouts and other recorded activities, newest first (at most 50): type, duration, distance, heart rate, minutes in heart rate zones 1 to 5, training effect and load, calories, Body Battery change, pace or power, and strength sets. Use activityId with get_activity_details.",
    (start, end) => getActivities(garmin, start, end, 50),
  );

  rangeTool("get_hydration", "Hydration", "Water the user logged each day, their goal and estimated sweat loss.", (start, end) => getHydration(garmin, start, end));
  rangeTool("get_health_snapshots", "Health Snapshots", "Two-minute Health Snapshot recordings: heart rate, HRV, stress, breathing rate and blood oxygen.", (start, end) =>
    getSnapshots(garmin, start, end),
  );
  // Garmin allows a year here, and these change slowly enough to need it.
  const year = { schema: YEAR, defaultDays: 364, maxDays: 364 };
  rangeTool("get_vo2_max", "VO2 max", "VO2 max by sport. Garmin only lists days it changed, so ask for a long range and use the newest row as the current value.", (start, end) => getVo2Max(garmin, start, end), year);
  rangeTool("get_weight", "Weight", "Every weigh-in: weight, BMI and, from a smart scale, body fat, water, muscle and bone. Also the weight goal.", (start, end) => getWeight(garmin, start, end), year);

  const dayTool = (name: string, title: string, description: string, load: (day: string) => Promise<unknown>) =>
    server.registerTool(name, { title, description, inputSchema: DAY, annotations: READ_ONLY }, ({ date: day = today }) => safely(() => load(day)));

  dayTool("get_fitness_age", "Fitness age", "Garmin's latest fitness age as of a date, what it is based on, and what would lower it.", (day) => getFitnessAge(garmin, day));
  dayTool("get_food_log", "Food log", "Food the user logged in Garmin on one day: meals, calories and nutrients, against their goals.", (day) => getFood(garmin, day));

  server.registerTool(
    "get_heart_rate_zones",
    { title: "Heart rate zones", description: "The heart rate where each of the user's zones 1 to 5 starts, per sport, and how the zones were set.", inputSchema: NOTHING, annotations: READ_ONLY },
    () => safely(() => getZones(garmin)),
  );

  server.registerTool(
    "get_day_timeline",
    {
      title: "Day timeline",
      description:
        "One measure through a single day, in local time: heart_rate (every 15 minutes), body_battery (hourly), hrv (every 30 minutes overnight) or blood_oxygen (hourly). Use for when something happened, not for daily totals.",
      inputSchema: TIMELINE,
      annotations: READ_ONLY,
    },
    ({ measure, date: day = today }) => safely(() => getDayTimeline(garmin, measure, day, env.TIMEZONE)),
  );

  server.registerTool(
    "get_activity_details",
    {
      title: "Activity details",
      description:
        "Everything Garmin measured for one activity, its splits, and its planned steps if it was a structured workout. Field names are Garmin's own: distances in meters, durations in seconds, speeds in meters per second, weights in grams. No second-by-second data.",
      inputSchema: ACTIVITY,
      annotations: READ_ONLY,
    },
    ({ activityId }) => safely(() => getActivityDetails(garmin, activityId)),
  );

  server.registerTool(
    "get_recovery_summary",
    {
      title: "Recovery summary",
      description:
        "How recovered the user looks on one day: HRV, resting heart rate and sleep compared with their previous 14 days, plus the last 7 days of training. Use for questions like 'am I recovered?' or 'should I train hard today?'",
      inputSchema: DAY,
      annotations: READ_ONLY,
    },
    ({ date: day = today }) => safely(() => getRecovery(garmin, day)),
  );

  return server;
}

/** Only our own error messages reach Claude; anything unexpected stays generic. */
async function safely(load: () => Promise<unknown>) {
  try {
    const data = await load();
    const empty = data === undefined || (Array.isArray(data) && data.length === 0);
    return { content: [{ type: "text" as const, text: empty ? "Garmin has no data for that." : JSON.stringify(data) }] };
  } catch (error) {
    const text = error instanceof GarminError ? error.message : "Something went wrong while reading Garmin data.";
    return { content: [{ type: "text" as const, text }], isError: true };
  }
}
