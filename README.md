# garmin-mcp

Ask your AI app about your own Garmin data: sleep, recovery, heart rate, workouts, fitness and body measurements.

This is a personal, read-only MCP server. MCP is the standard way to give an AI app new abilities. It runs in your own Cloudflare account, and only you can sign in.

Examples of what you can ask:

- Did I sleep badly before my slow run?
- How is my resting heart rate compared with the last two weeks?
- How much time did I spend in each heart rate zone this week?

```mermaid
flowchart LR
  App[Your AI app] -->|asks| Server[MCP server on Cloudflare]
  Server -->|reads only| Garmin[Garmin Personal API]
  Server -->|checks it's you| SignIn[GitHub or Google]
  Server --- Storage[(Cloudflare storage: sign-ins and Garmin token)]
```

## What it can read

There are 14 tools. Each fetches one kind of data, and none can change anything.

| Tool | What it returns |
|---|---|
| `get_sleep` | Bedtime, wake time, stages, score, heart rate, stress, breathing, blood oxygen, naps and sleep need |
| `get_hrv` | Overnight HRV, best five minutes, 7-day average, baseline and status |
| `get_recovery_summary` | One day’s HRV, resting heart rate and sleep against the previous 14 days, plus 7 days of training |
| `get_daily_stats` | Heart rate, Body Battery, stress, breathing, blood oxygen, steps, floors, calories and intensity minutes |
| `get_day_timeline` | One measure through one day |
| `get_health_snapshots` | Two-minute Health Snapshot recordings |
| `get_activities` | Type, duration, distance, heart rate zones, training load, calories, speed, power and strength sets |
| `get_activity_details` | Every measurement for one activity, with splits and planned workout steps |
| `get_vo2_max` | VO2 max by sport, on the days it changed |
| `get_fitness_age` | Fitness age and what would lower it |
| `get_heart_rate_zones` | Where each heart rate zone starts, per sport |
| `get_weight` | Weigh-ins, body composition and weight goal |
| `get_hydration` | Water logged, goal and estimated sweat loss |
| `get_food_log` | Food logged on one day, with calories and nutrients |

What comes back depends on your watch and what you log. Anything Garmin didn’t record is left out, not guessed.

## How it works

1. Your AI app connects to the server and is told to sign in.
2. You sign in with GitHub or Google. The server checks that it’s your account.
3. You ask a question. The app picks the tools that fit.
4. The server asks Garmin, trims the records to short rows and sends them back.

The server keeps no health data.

## Security

- Every tool only reads.
- Your keys are stored as Cloudflare secrets, never in this repository.
- The Garmin token is stored encrypted. The GitHub or Google token is used once and not stored.
- Names, notes, locations and account IDs are removed before anything reaches the AI app. Food and brand names stay in the food log.
- If sign-in isn’t set up, nobody gets in.

The data you ask about is sent to your AI app. That is the point of the server, but know that it happens.

## Set up your own

You need a Garmin Connect account, a [Cloudflare account](https://dash.cloudflare.com/sign-up) and [Node 24](https://nodejs.org). You also need a GitHub or Google account to sign in with.

### 1. Put it online

1. Download this repository and open a terminal in its folder.
2. Run `npm install`, then `npm run login`.
3. Open `wrangler.jsonc` and set your `TIMEZONE`.
4. Run `npm run deploy` and copy the address it prints. Nobody can sign in yet.

### 2. Choose your sign-in

Do one of these, or both. Each command asks you to paste a value.

**GitHub**

1. Find your ID number at `https://api.github.com/users/YOUR_NAME`. Put it in `ALLOWED_GITHUB_ID` in `wrangler.jsonc`, then run `npm run deploy` again.
2. [Create a GitHub OAuth app](https://github.com/settings/applications/new). Set the callback URL to `https://YOUR-ADDRESS/callback`.
3. Run `npm run github-id` and `npm run github-secret`.

**Google**

1. In the [Google Auth Platform](https://console.cloud.google.com/auth/overview), create a project and select **Get started**. Choose **External**.
2. Under **Audience**, add your own email as a test user.
3. Under **Clients**, create a **Web application** client. Add `https://YOUR-ADDRESS/callback` as an authorized redirect URI.
4. Run `npm run google-id`, `npm run google-secret` and `npm run google-email`.

### 3. Connect Garmin

[Create a Garmin key](https://connect.garmin.com/app/settings/personalApiToken), then run `npm run garmin-key`.

### 4. Connect your AI app

In Claude, add a custom connector with `https://YOUR-ADDRESS/mcp` and sign in. Other apps that support remote MCP servers should work the same way, but only Claude has been tried.

## Tests

Run `npm run typecheck` and `npm test`. The tests use made-up data.

## Limits

- Garmin’s Personal API has no Training Readiness, Training Status, race predictions or training plans. The recovery summary is this project’s own comparison, not Garmin’s score or medical advice.
- Garmin keys expire after a year at most.
- It only reads. It can’t log anything, change anything or send workouts to your watch.

## Help

Questions or problems? Open an issue on this repository.

## Credits

Built with AI-assisted development.
