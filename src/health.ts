// Body measurements and logs: VO2 max, weight, fitness age, zones, water, food and Health Snapshots.
import { at, compact, list, per, type Row } from "./data.ts";
import type { GarminClient } from "./garmin.ts";

/** Garmin only sends the days VO2 max changed, so short ranges are often empty. */
export async function getVo2Max(garmin: GarminClient, startDate: string, endDate: string): Promise<Row[]> {
  const days = await garmin.get<Row[]>(`/metrics-service/metrics/maxmet/daily/${startDate}/${endDate}`);
  return list(days).flatMap((day) =>
    ["generic", "cycling", "rowing"].flatMap((sport) => {
      const vo2Max = at(day, sport, "vo2MaxPreciseValue") ?? at(day, sport, "vo2MaxValue");
      if (typeof vo2Max !== "number") return [];
      return [{ date: at(day, sport, "calendarDate"), sport: sport === "generic" ? "running or walking" : sport, vo2Max }];
    }),
  );
}

/** Garmin's documents say kilograms, but its answers have been seen in grams. Nobody weighs 1,000 kg. */
const kilograms = (value: unknown) => per(value, typeof value === "number" && value > 1000 ? 1000 : 1, 2);

export async function getWeight(garmin: GarminClient, startDate: string, endDate: string) {
  const [result, goals] = await Promise.all([
    garmin.get<{ dailyWeightSummaries?: Row[]; previousDateWeight?: Row }>(`/weight-service/weight/range/${startDate}/${endDate}`, { includeAll: "true" }),
    garmin.get<{ userGoals?: Row[] }>(`/goal-service/goal/user/effective/weightgoal/${startDate}/${endDate}`),
  ]);
  const measurement = (row: Row | undefined) =>
    compact({
      date: row?.calendarDate,
      weightKg: kilograms(row?.weight),
      bmi: per(row?.bmi, 1),
      bodyFatPercent: per(row?.bodyFat, 1),
      bodyWaterPercent: per(row?.bodyWater, 1),
      muscleMassKg: kilograms(row?.muscleMass),
      boneMassKg: kilograms(row?.boneMass),
      visceralFat: row?.visceralFat,
      metabolicAge: row?.metabolicAge,
    });
  const measurements = list(result?.dailyWeightSummaries)
    .flatMap((day) => (list(day.allWeightMetrics).length ? list(day.allWeightMetrics) : [day.latestWeight as Row]))
    .map(measurement)
    .filter((row) => row.weightKg !== undefined);
  const before = measurement(result?.previousDateWeight);
  const goal = goals?.userGoals?.at(-1)?.goalValue;
  if (!measurements.length && before.weightKg === undefined && goal === undefined) return undefined;
  return compact({ measurements, lastBeforeRange: before.weightKg === undefined ? undefined : before, goalKg: per(goal, 1000, 2) });
}

export async function getFitnessAge(garmin: GarminClient, date: string) {
  const path = `/fitnessage-service/fitnessage/v2/${date}`;
  // Garmin documents a list but sends one record.
  const result = await garmin.get<Row | Row[]>(path, { fullHistoryScan: "true" });
  const latest = Array.isArray(result) ? result[0] : result;
  if (typeof latest?.fitnessAge !== "number") return undefined;
  const parts = Object.entries((latest.components ?? {}) as Record<string, Row>).map(([name, part]) => [
    name,
    compact({ value: per(part.value, 1), target: per(part.targetValue, 1), fitnessAgeAtTarget: per(part.potentialAge, 1), outOfDate: part.stale === true || undefined }),
  ]);
  return compact({
    fitnessAge: per(latest.fitnessAge, 1),
    actualAge: latest.chronologicalAge,
    achievableFitnessAge: per(latest.achievableFitnessAge, 1),
    previousFitnessAge: per(latest.previousFitnessAge, 1),
    lastUpdated: latest.lastUpdated,
    basedOn: Object.fromEntries(parts),
  });
}

export async function getZones(garmin: GarminClient): Promise<Row[]> {
  const zones = await garmin.get<Row[]>("/biometric-service/heartRateZones/v2");
  return list(zones).map((row) =>
    compact({
      sport: row.sport,
      basedOn: row.trainingMethod,
      zoneStartsAt: [1, 2, 3, 4, 5].map((zone) => row[`zone${zone}Floor`]),
      maxHeartRate: row.maxHeartRateUsed,
      restingHeartRate: row.restingHeartRateUsed,
      lactateThresholdHeartRate: row.lactateThresholdHeartRateUsed,
    }),
  );
}

export async function getHydration(garmin: GarminClient, startDate: string, endDate: string): Promise<Row[]> {
  const days = await garmin.get<Row[]>(`/usersummary-service/stats/hydration/daily/${startDate}/${endDate}`);
  return list(days).map((day) =>
    compact({
      date: day.calendarDate,
      drankMl: per(day.valueInML, 1, 0),
      goalMl: per(day.goalInML, 1, 0),
      sweatLossMl: per(day.sweatLossInML, 1, 0),
      drankDuringActivitiesMl: per(day.activityIntakeInML, 1, 0),
    }),
  );
}

export async function getFood(garmin: GarminClient, date: string) {
  const log = await garmin.get<Row>(`/nutrition-service/food/logs/${date}`, { includeMedia: "false" });
  const nutrition = (row: unknown) =>
    compact({
      calories: at(row, "calories"),
      proteinGrams: at(row, "protein"),
      carbsGrams: at(row, "carbs"),
      fatGrams: at(row, "fat"),
      fiberGrams: at(row, "fiber"),
      sugarGrams: at(row, "sugar"),
      sodiumMg: at(row, "sodium"),
    });
  const meals = list(log?.mealDetails)
    .filter((meal) => list(meal.loggedFoods).length)
    .map((meal) => ({
      meal: at(meal, "meal", "mealName"),
      total: nutrition(meal.mealNutritionContent),
      foods: list(meal.loggedFoods).map((food) =>
        compact({
          food: at(food, "foodMetaData", "foodName"),
          brand: at(food, "foodMetaData", "brandName"),
          servings: food.servingQty,
          // Garmin gives this for a single serving.
          perServing: nutrition(food.nutritionContent),
        }),
      ),
    }));
  if (!meals.length) return undefined;
  return { date, total: nutrition(log?.dailyNutritionContent), goal: nutrition(log?.dailyNutritionGoals), meals };
}

/** Health Snapshots and similar recordings. Their names and notes are left out. */
export async function getSnapshots(garmin: GarminClient, startDate: string, endDate: string): Promise<Row[]> {
  const snapshots = await garmin.get<Row[]>(`/wellnessactivity-service/activity/summary/range/${startDate}/${endDate}`);
  return list(snapshots).map((snapshot) => ({
    // Garmin documents these dates as records, but may send plain text.
    date: at(snapshot, "calendarDate", "localDate") ?? snapshot.calendarDate,
    type: snapshot.wellnessActivityType,
    readings: list(snapshot.summaryTypeDataList).map((reading) =>
      compact({ measure: reading.summaryType, average: per(reading.avgValue, 1), low: per(reading.minValue, 1), high: per(reading.maxValue, 1) }),
    ),
  }));
}
