import type { Env, TradeExportMode } from "./types.ts";
import { requireApiAuth } from "./lib/auth.ts";
import { buildCorsHeaders, csvResponse, jsonResponse } from "./lib/cors.ts";
import { AppError, safeErrorPayload } from "./lib/errors.ts";
import { cleanupIdempotencyKeys, idempotent } from "./lib/idempotency.ts";
import { errorFields, logEvent } from "./lib/log.ts";
import { resolveTimezone } from "./lib/settings.ts";
import { toLocalDate } from "./lib/time.ts";
import { parseBody, parsePositiveIntId } from "./lib/validation.ts";
import { getAnalyticsDigest, getTodaySummary } from "./routes/analytics.ts";
import { handleBotWebhook } from "./routes/bot.ts";
import {
  createActivity,
  createAppList,
  createJournal,
  createWellness,
  deleteActivity,
  deleteAppList,
  deleteJournal,
  deleteWellness,
  getDefaults,
  listActivity,
  listAppLists,
  listJournal,
  listWellness,
  reorderAppLists,
  setDefaults,
  updateActivity,
  updateAppList,
  updateJournal,
  updateWellness,
} from "./routes/custom.ts";
import { createFinance, deleteFinance, listFinance, updateFinance } from "./routes/finance.ts";
import {
  contributeGoal,
  createFinanceAccount,
  createFinanceTransfer,
  createGoal,
  deleteBudget,
  deleteGoal,
  getFinanceSummary,
  listBudgets,
  listFinanceAccounts,
  listGoals,
  listRecurringFinance,
  materializeRecurringFinance,
  updateFinanceAccount,
  updateGoal,
  upsertBudget,
} from "./routes/finance13.ts";
import {
  getActivityStats,
  getActiveTimer,
  getCharts,
  getDashboard,
  getExerciseLastTime,
  getMealStats,
  getMedicationAdherence,
  createNap,
  getPhase13Settings,
  getReportsCharts,
  listExerciseHistory,
  getSleepStats,
  getWorkoutStats,
  globalSearch,
  repeatMeal,
  setPhase13Settings,
  startActivityTimer,
  stopActivityTimer,
} from "./routes/phase13.ts";
import { handleMuseRequest } from "./routes/muse.ts";
import { handlePickleMcpRequest } from "./routes/pickleMcp.ts";
import { createMeal, deleteMeal, getMealInsights, listMeals, updateMeal } from "./routes/meals.ts";
import {
  createEmotionJournal,
  deleteEmotionJournal,
  listEmotionJournal,
  updateEmotionJournal,
} from "./routes/emotion.ts";
import { getEmotionInsights } from "./routes/emotionInsights.ts";
import { routeFinanceJournal } from "./routes/financeJournal.ts";
import {
  createTradeScreenshot, createTradingSetup, createTradingStrategy,
  deleteTradeScreenshot, deleteTradingSetup, deleteTradingStrategy,
  exportTradingJournalCsv, getTradingJournalOverview, getTradingRiskLimits,
  importTradingCsv, listTradeScreenshots, listTradingSetups,
  listTradingSetupVersions, listTradingStrategies, listTradingStrategyVersions,
  previewTradingImport, putTradingRiskLimits, updateTradeJournal,
  updateTradingSetup, updateTradingStrategy,
} from "./routes/tradingJournal.ts";
import { restoreResource } from "./routes/restore.ts";
import { createSleep, deleteSleep, listSleep, updateSleep } from "./routes/sleep.ts";
import { getSleepAnalytics } from "./routes/sleepAnalytics.ts";
import {
  createTask,
  deleteTask,
  listOverdueTasks,
  listTaskTemplates,
  listTasks,
  skipTask,
  updateTask,
} from "./routes/tasks.ts";
import {
  addTradeCheckin,
  addTradeExit,
  createTrade,
  createTransfer,
  createVariable,
  deleteTrade,
  deleteTradeExit,
  deleteTransfer,
  deleteVariable,
  createTradingAccount,
  generateTradesCsv,
  getTradingStats,
  getTradingWeeklyReview,
  listTradingAccounts,
  listTrades,
  listTransfers,
  listVariables,
  updateTrade,
  updateTradingAccount,
  updateTradingAccountById,
  updateTransfer,
  updateVariable,
} from "./routes/trading.ts";
import {
  addExercise,
  deleteExercise,
  deleteWorkout,
  endWorkout,
  getActiveWorkout,
  listWorkouts,
  startWorkout,
  updateExercise,
  updateWorkout,
} from "./routes/workout.ts";
import {
  addGymPlanItem,
  deleteGymPlanItem,
  doneGymPlanItem,
  generateGymPlan,
  getGymPlan,
  patchGymPlanItem,
} from "./routes/gymPlan.ts";
import {
  aiAnalyzeRequestSchema,
  aiDataLevelSchema,
  deleteAiReport,
  getAiDataLevel,
  listAiReports,
  previewAiPayload,
  runAiAnalysis,
  setAiDataLevel,
} from "./services/ai.ts";
import { getBackupStatus, listBackupRuns, runFullBackup } from "./services/backup.ts";
import { runBotReminders, runDailyHousekeeping } from "./services/reminders.ts";

function matchId(pathname: string, regex: RegExp): string | null {
  const m = pathname.match(regex);
  return m?.[1] ?? null;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const cors = buildCorsHeaders(request, env);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;
    const requestId = crypto.randomUUID();

    // Public health check (no sensitive data)
    if (pathname === "/health" && method === "GET") {
      return jsonResponse({ ok: true, service: "life-tracker-api", version: "1.2.5", previous_version: "1.2.4" }, cors);
    }

    // Telegram Bot Webhook (protected by X-Telegram-Bot-Api-Secret-Token + user allowlist)
    if (pathname === "/bot" && method === "POST") {
      return handleBotWebhook(request, env, ctx);
    }

    // Pickle MCP server (V1.2.5): own PICKLE_MCP_TOKEN auth, broad
    // read/write/delete tools. Must run BEFORE Telegram initData auth.
    if (pathname === "/mcp" || pathname === "/mcp/") {
      return handlePickleMcpRequest(request, env, ctx);
    }

    // Muse API (phase 9): own MUSE_API_TOKEN auth, least-privilege surface.
    // Must run BEFORE Telegram initData auth below.
    if (pathname === "/api/muse" || pathname.startsWith("/api/muse/")) {
      return handleMuseRequest(request, env, cors, ctx);
    }

    // All /api/* endpoints strictly require verified Telegram initData + allowed user ID
    if (pathname.startsWith("/api/")) {
      try {
        await requireApiAuth(request, env);
        // Per-request timezone: ui_defaults.timezone -> env.TIMEZONE -> Asia/Tehran.
        const tz = await resolveTimezone(env);

        // --- Undo (soft-delete restore) ---
        const restoreMatch = pathname.match(/^\/api\/restore\/([a-z]+)\/(\d+)$/);
        if (restoreMatch && method === "POST") {
          return jsonResponse(
            await restoreResource(env, restoreMatch[1]!, restoreMatch[2]!),
            cors
          );
        }

        // --- Summary & AI Digest ---
        if (pathname === "/api/summary" && method === "GET") {
          return jsonResponse(await getTodaySummary(env, tz), cors);
        }
        if (pathname === "/api/analytics/digest" && method === "GET") {
          return jsonResponse(await getAnalyticsDigest(request, env, tz), cors);
        }
        // --- Phase 13 aggregates ---
        if (pathname === "/api/dashboard" && method === "GET") {
          return jsonResponse(await getDashboard(env, tz), cors);
        }
        if (pathname === "/api/reports/charts" && method === "GET") {
          return jsonResponse(await getReportsCharts(request, env, tz), cors);
        }
        if (pathname === "/api/charts" && method === "GET") {
          return jsonResponse(await getCharts(request, env, tz), cors);
        }
        if (pathname === "/api/search" && method === "GET") {
          return jsonResponse(await globalSearch(request, env), cors);
        }
        if (pathname === "/api/settings/phase13" && method === "GET") {
          return jsonResponse(await getPhase13Settings(env), cors);
        }
        if (pathname === "/api/settings/phase13" && method === "PUT") {
          return jsonResponse(await setPhase13Settings(request, env), cors);
        }

        // --- Settings defaults (incl. timezone) & customizable lists ---
        if (pathname === "/api/settings/defaults" && method === "GET") {
          return jsonResponse(await getDefaults(env), cors);
        }
        if (pathname === "/api/settings/defaults" && method === "PUT") {
          return jsonResponse(await setDefaults(request, env), cors);
        }
        if (pathname === "/api/lists" && method === "GET") {
          return jsonResponse(await listAppLists(request, env), cors);
        }
        if (pathname === "/api/lists/reorder" && method === "PUT") {
          return jsonResponse(await reorderAppLists(request, env), cors);
        }
        if (pathname === "/api/lists" && method === "POST") {
          return jsonResponse(await createAppList(request, env), cors, 201);
        }
        const listId = matchId(pathname, /^\/api\/lists\/(\d+)$/);
        if (listId) {
          if (method === "PATCH") return jsonResponse(await updateAppList(request, env, listId), cors);
          if (method === "DELETE") return jsonResponse(await deleteAppList(env, listId), cors);
        }

        // --- Activity ---
        if (pathname === "/api/activity" && method === "GET") {
          return jsonResponse(await listActivity(request, env, tz), cors);
        }
        if (pathname === "/api/activity" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/activity", () => createActivity(request, env, tz)),
            cors,
            201
          );
        }
        if (pathname === "/api/activity/stats" && method === "GET") {
          return jsonResponse(await getActivityStats(request, env, tz), cors);
        }
        if (pathname === "/api/activity/timer/active" && method === "GET") {
          return jsonResponse(await getActiveTimer(env), cors);
        }
        if (pathname === "/api/activity/timer/start" && method === "POST") {
          return jsonResponse(await startActivityTimer(request, env, tz), cors, 201);
        }
        const timerStopId = matchId(pathname, /^\/api\/activity\/timer\/(\d+)\/stop$/);
        if (timerStopId && method === "POST") {
          return jsonResponse(await stopActivityTimer(request, env, timerStopId), cors);
        }
        const actId = matchId(pathname, /^\/api\/activity\/(\d+)$/);
        if (actId) {
          if (method === "PATCH") return jsonResponse(await updateActivity(request, env, actId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteActivity(env, actId), cors);
        }

        // --- Wellness ---
        if (pathname === "/api/wellness" && method === "GET") {
          return jsonResponse(await listWellness(request, env, tz), cors);
        }
        if (pathname === "/api/wellness" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/wellness", () => createWellness(request, env, tz)),
            cors,
            201
          );
        }
        if (pathname === "/api/wellness/adherence" && method === "GET") {
          return jsonResponse(await getMedicationAdherence(request, env, tz), cors);
        }
        const wellId = matchId(pathname, /^\/api\/wellness\/(\d+)$/);
        if (wellId) {
          if (method === "PATCH") return jsonResponse(await updateWellness(request, env, wellId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteWellness(env, wellId), cors);
        }

        // --- Trading journal ---
        if (pathname === "/api/trading/journal" && method === "GET") {
          return jsonResponse(await listJournal(request, env), cors);
        }
        if (pathname === "/api/trading/journal" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/trading/journal", () => createJournal(request, env, tz)),
            cors,
            201
          );
        }
        const journalId = matchId(pathname, /^\/api\/trading\/journal\/(\d+)$/);
        if (journalId) {
          if (method === "PATCH") return jsonResponse(await updateJournal(request, env, journalId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteJournal(env, journalId), cors);
        }

        // --- Emotional journal (phase 15, separate from trading) ---
        if (pathname === "/api/emotion-journal" && method === "GET") {
          return jsonResponse(await listEmotionJournal(request, env), cors);
        }
        if (
          (pathname === "/api/emotion-journal/insights" ||
            pathname === "/api/emotion-journal/analytics") &&
          method === "GET"
        ) {
          return jsonResponse(await getEmotionInsights(request, env, tz), cors);
        }
        if (pathname === "/api/emotion-journal" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/emotion-journal", () =>
              createEmotionJournal(request, env, tz)
            ),
            cors,
            201
          );
        }
        const emotionId = matchId(pathname, /^\/api\/emotion-journal\/(\d+)$/);
        if (emotionId) {
          if (method === "PATCH") return jsonResponse(await updateEmotionJournal(request, env, emotionId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteEmotionJournal(env, emotionId), cors);
        }

        // --- V1.2.0 Trading + Finance journals ---
        if (pathname.startsWith("/api/finance-journal")) {
          const fin = await routeFinanceJournal(request, env, tz);
          if (fin) return "csv" in fin ? csvResponse(fin.csv, fin.filename, cors) : jsonResponse(fin.body, cors, fin.status);
        }
        if (pathname === "/api/trading-journal/overview" && method === "GET")
          return jsonResponse(await getTradingJournalOverview(request, env, tz), cors);
        if (pathname === "/api/trading-journal/strategies" && method === "GET")
          return jsonResponse(await listTradingStrategies(env), cors);
        if (pathname === "/api/trading-journal/strategies" && method === "POST")
          return jsonResponse(await idempotent(request, env, "POST /api/trading-journal/strategies", () => createTradingStrategy(request, env)), cors, 201);
        if (pathname === "/api/trading-journal/setups" && method === "GET")
          return jsonResponse(await listTradingSetups(env), cors);
        if (pathname === "/api/trading-journal/setups" && method === "POST")
          return jsonResponse(await idempotent(request, env, "POST /api/trading-journal/setups", () => createTradingSetup(request, env)), cors, 201);
        const stratVer = matchId(pathname, /^\/api\/trading-journal\/strategies\/([^/]+)\/versions$/);
        if (stratVer && method === "GET") return jsonResponse(await listTradingStrategyVersions(env, stratVer), cors);
        const setupVer = matchId(pathname, /^\/api\/trading-journal\/setups\/([^/]+)\/versions$/);
        if (setupVer && method === "GET") return jsonResponse(await listTradingSetupVersions(env, setupVer), cors);
        const stratId = matchId(pathname, /^\/api\/trading-journal\/strategies\/([^/]+)$/);
        if (stratId) {
          if (method === "PATCH") return jsonResponse(await updateTradingStrategy(request, env, stratId), cors);
          if (method === "DELETE") return jsonResponse(await deleteTradingStrategy(env, stratId), cors);
        }
        const setupId = matchId(pathname, /^\/api\/trading-journal\/setups\/([^/]+)$/);
        if (setupId) {
          if (method === "PATCH") return jsonResponse(await updateTradingSetup(request, env, setupId), cors);
          if (method === "DELETE") return jsonResponse(await deleteTradingSetup(env, setupId), cors);
        }
        const tjTrade = matchId(pathname, /^\/api\/trading-journal\/trades\/([^/]+)\/journal$/);
        if (tjTrade && method === "PATCH") return jsonResponse(await updateTradeJournal(request, env, tjTrade), cors);
        const tjShots = matchId(pathname, /^\/api\/trading-journal\/trades\/([^/]+)\/screenshots$/);
        if (tjShots && method === "GET") return jsonResponse(await listTradeScreenshots(env, tjShots), cors);
        if (tjShots && method === "POST")
          return jsonResponse(await idempotent(request, env, `POST /api/trading-journal/trades/${tjShots}/screenshots`, () => createTradeScreenshot(request, env, tjShots)), cors, 201);
        const tjShot = matchId(pathname, /^\/api\/trading-journal\/screenshots\/([^/]+)$/);
        if (tjShot && method === "DELETE") return jsonResponse(await deleteTradeScreenshot(env, tjShot), cors);
        if (pathname === "/api/trading-journal/risk-limits" && method === "GET")
          return jsonResponse(await getTradingRiskLimits(request, env), cors);
        if (pathname === "/api/trading-journal/risk-limits" && method === "PUT")
          return jsonResponse(await putTradingRiskLimits(request, env), cors);
        if (pathname === "/api/trading-journal/import/preview" && method === "POST")
          return jsonResponse(await previewTradingImport(request, env), cors);
        if (pathname === "/api/trading-journal/import" && method === "POST")
          return jsonResponse(await idempotent(request, env, "POST /api/trading-journal/import", () => importTradingCsv(request, env, tz)), cors, 201);
        if (pathname === "/api/trading-journal/export" && method === "GET")
          return jsonResponse(await exportTradingJournalCsv(request, env), cors);

        // --- Tasks ---
        if (pathname === "/api/tasks" && method === "GET") {
          return jsonResponse(await listTasks(request, env, tz), cors);
        }
        if (pathname === "/api/tasks" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/tasks", () => createTask(request, env, tz)),
            cors,
            201
          );
        }
        if (pathname === "/api/tasks/overdue" && method === "GET") {
          return jsonResponse(await listOverdueTasks(env, tz), cors);
        }
        if (pathname === "/api/tasks/templates" && method === "GET") {
          return jsonResponse(await listTaskTemplates(env, tz), cors);
        }
        const taskSkipId = matchId(pathname, /^\/api\/tasks\/(\d+)\/skip$/);
        if (taskSkipId && method === "POST") {
          return jsonResponse(await skipTask(env, taskSkipId, tz), cors);
        }
        const taskId = matchId(pathname, /^\/api\/tasks\/(\d+)$/);
        if (taskId) {
          if (method === "PATCH") return jsonResponse(await updateTask(request, env, taskId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteTask(env, taskId), cors);
        }

        // --- Sleep ---
        if (pathname === "/api/sleep" && method === "GET") {
          return jsonResponse(await listSleep(request, env), cors);
        }
        if (pathname === "/api/sleep" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/sleep", () => createSleep(request, env, tz)),
            cors,
            201
          );
        }
        if (pathname === "/api/sleep/nap" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/sleep/nap", () =>
              createNap(request, env, tz)
            ),
            cors,
            201
          );
        }
        if (pathname === "/api/sleep/analytics" && method === "GET") {
          return jsonResponse(await getSleepAnalytics(request, env, tz), cors);
        }
        if (pathname === "/api/sleep/stats" && method === "GET") {
          return jsonResponse(await getSleepStats(request, env, tz), cors);
        }
        const sleepId = matchId(pathname, /^\/api\/sleep\/(\d+)$/);
        if (sleepId) {
          if (method === "PATCH") return jsonResponse(await updateSleep(request, env, sleepId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteSleep(env, sleepId), cors);
        }

        // --- Meals ---
        if (pathname === "/api/meals" && method === "GET") {
          return jsonResponse(await listMeals(request, env), cors);
        }
        if (pathname === "/api/meals" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/meals", () => createMeal(request, env, tz)),
            cors,
            201
          );
        }
        if (pathname === "/api/meals/insights" && method === "GET") {
          return jsonResponse(await getMealInsights(request, env, tz), cors);
        }
        if (pathname === "/api/meals/stats" && method === "GET") {
          return jsonResponse(await getMealStats(request, env, tz), cors);
        }
        const mealRepeatId = matchId(pathname, /^\/api\/meals\/(\d+)\/repeat$/);
        if (mealRepeatId && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, `POST /api/meals/${mealRepeatId}/repeat`, () =>
              repeatMeal(request, env, mealRepeatId, tz)
            ),
            cors,
            201
          );
        }
        const mealId = matchId(pathname, /^\/api\/meals\/(\d+)$/);
        if (mealId) {
          if (method === "PATCH") return jsonResponse(await updateMeal(request, env, mealId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteMeal(env, mealId), cors);
        }

        // --- Workouts ---
        if (pathname === "/api/workout/active" && method === "GET") {
          return jsonResponse(await getActiveWorkout(env), cors);
        }
        if (pathname === "/api/workouts/exercises" && method === "GET") {
          return jsonResponse(await listExerciseHistory(request, env), cors);
        }
        if (pathname === "/api/workout/last" && method === "GET") {
          return jsonResponse(await getExerciseLastTime(request, env), cors);
        }
        if (pathname === "/api/workout/stats" && method === "GET") {
          return jsonResponse(await getWorkoutStats(request, env, tz), cors);
        }
        if (pathname === "/api/workouts" && method === "GET") {
          return jsonResponse(await listWorkouts(request, env), cors);
        }
        if (pathname === "/api/workout/start" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/workout/start", () => startWorkout(request, env, tz)),
            cors,
            201
          );
        }
        if (pathname === "/api/workout/end" && method === "POST") {
          return jsonResponse(await endWorkout(request, env), cors);
        }
        if (pathname === "/api/workout/exercise" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/workout/exercise", () => addExercise(request, env)),
            cors,
            201
          );
        }
        const exId = matchId(pathname, /^\/api\/workout\/exercise\/(\d+)$/);
        if (exId) {
          if (method === "PATCH") return jsonResponse(await updateExercise(request, env, exId), cors);
          if (method === "DELETE") return jsonResponse(await deleteExercise(env, exId), cors);
        }
        const workoutId = matchId(pathname, /^\/api\/workouts\/(\d+)$/);
        if (workoutId) {
          if (method === "PATCH") return jsonResponse(await updateWorkout(request, env, workoutId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteWorkout(env, workoutId), cors);
        }

        // --- Weekly gym plan (V1.2.2) ---
        if (pathname === "/api/gym/plan" && method === "GET") {
          return jsonResponse(await getGymPlan(request, env, tz), cors);
        }
        if (pathname === "/api/gym/plan/generate" && method === "POST") {
          return jsonResponse(await generateGymPlan(request, env, tz), cors);
        }
        if (pathname === "/api/gym/plan/item" && method === "POST") {
          return jsonResponse(await addGymPlanItem(request, env, tz), cors, 201);
        }
        const gymDoneId = matchId(pathname, /^\/api\/gym\/plan\/item\/(\d+)\/done$/);
        if (gymDoneId && method === "POST") {
          return jsonResponse(await doneGymPlanItem(request, env, gymDoneId, tz), cors);
        }
        const gymItemId = matchId(pathname, /^\/api\/gym\/plan\/item\/(\d+)$/);
        if (gymItemId) {
          if (method === "PATCH") return jsonResponse(await patchGymPlanItem(request, env, gymItemId), cors);
          if (method === "DELETE") return jsonResponse(await deleteGymPlanItem(env, gymItemId), cors);
        }

        // --- Trading ---
        if (pathname === "/api/trading/variables" && method === "GET") {
          return jsonResponse(await listVariables(env), cors);
        }
        if (pathname === "/api/trading/variables" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/trading/variables", () => createVariable(request, env)),
            cors,
            201
          );
        }
        const varId = matchId(pathname, /^\/api\/trading\/variables\/(\d+)$/);
        if (varId) {
          if (method === "PATCH") return jsonResponse(await updateVariable(request, env, varId), cors);
          if (method === "DELETE") return jsonResponse(await deleteVariable(env, varId), cors);
        }
        if (pathname === "/api/trading/stats" && method === "GET") {
          return jsonResponse(await getTradingStats(request, env, tz), cors);
        }
        if (pathname === "/api/trading/weekly-review" && method === "GET") {
          return jsonResponse(await getTradingWeeklyReview(request, env, tz), cors);
        }
        if (pathname === "/api/trading/accounts" && method === "GET") {
          return jsonResponse(await listTradingAccounts(env), cors);
        }
        if (pathname === "/api/trading/accounts" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/trading/accounts", () =>
              createTradingAccount(request, env)
            ),
            cors,
            201
          );
        }
        const tradingAccountId = matchId(pathname, /^\/api\/trading\/accounts\/(\d+)$/);
        if (tradingAccountId && method === "PATCH") {
          return jsonResponse(
            await updateTradingAccountById(request, env, tradingAccountId),
            cors
          );
        }
        if (pathname === "/api/trading/account" && method === "PATCH") {
          return jsonResponse(await updateTradingAccount(request, env), cors);
        }
        if (pathname === "/api/trading/transfers" && method === "GET") {
          return jsonResponse(await listTransfers(request, env), cors);
        }
        if (pathname === "/api/trading/transfers" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/trading/transfers", () => createTransfer(request, env, tz)),
            cors,
            201
          );
        }
        const transferId = matchId(pathname, /^\/api\/trading\/transfers\/(\d+)$/);
        if (transferId) {
          if (method === "PATCH") return jsonResponse(await updateTransfer(request, env, transferId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteTransfer(env, transferId), cors);
        }

        if (pathname === "/api/trading/trades" && method === "GET") {
          return jsonResponse(await listTrades(request, env), cors);
        }
        if (pathname === "/api/trading/trades" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/trading/trades", () => createTrade(request, env, tz)),
            cors,
            201
          );
        }
        if (pathname === "/api/trading/export" && method === "GET") {
          const modeParam = url.searchParams.get("mode");
          const mode: TradeExportMode = modeParam === "external" ? "external" : "personal";
          const fromDate = url.searchParams.get("from");
          const toDate = url.searchParams.get("to");
          const csv = await generateTradesCsv(env, mode, fromDate, toDate);
          const today = toLocalDate(new Date(), tz);
          return csvResponse(csv, `trades_${mode}_${today}.csv`, cors);
        }
        const tradeExitId = matchId(pathname, /^\/api\/trading\/trades\/(\d+)\/exits$/);
        if (tradeExitId && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, `POST /api/trading/trades/${tradeExitId}/exits`, () =>
              addTradeExit(request, env, tradeExitId, tz)
            ),
            cors,
            201
          );
        }
        const exitDelId = matchId(pathname, /^\/api\/trading\/exits\/(\d+)$/);
        if (exitDelId && method === "DELETE") {
          return jsonResponse(await deleteTradeExit(env, exitDelId), cors);
        }
        const tradeCheckinId = matchId(pathname, /^\/api\/trading\/trades\/(\d+)\/checkins$/);
        if (tradeCheckinId && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, `POST /api/trading/trades/${tradeCheckinId}/checkins`, () =>
              addTradeCheckin(request, env, tradeCheckinId, tz)
            ),
            cors,
            201
          );
        }
        const tradeId = matchId(pathname, /^\/api\/trading\/trades\/(\d+)$/);
        if (tradeId) {
          if (method === "PATCH") return jsonResponse(await updateTrade(request, env, tradeId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteTrade(env, tradeId), cors);
        }

        // --- Finance ---
        if (pathname === "/api/finance" && method === "GET") {
          return jsonResponse(await listFinance(request, env, tz), cors);
        }
        if (pathname === "/api/finance" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/finance", () => createFinance(request, env, tz)),
            cors,
            201
          );
        }
        if (pathname === "/api/finance/summary" && method === "GET") {
          return jsonResponse(await getFinanceSummary(env, tz), cors);
        }
        if (pathname === "/api/finance/accounts" && method === "GET") {
          return jsonResponse(await listFinanceAccounts(env), cors);
        }
        if (pathname === "/api/finance/accounts" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/finance/accounts", () =>
              createFinanceAccount(request, env)
            ),
            cors,
            201
          );
        }
        const finAccountId = matchId(pathname, /^\/api\/finance\/accounts\/(\d+)$/);
        if (finAccountId && method === "PATCH") {
          return jsonResponse(await updateFinanceAccount(request, env, finAccountId), cors);
        }
        if (pathname === "/api/finance/transfer" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/finance/transfer", () =>
              createFinanceTransfer(request, env, tz)
            ),
            cors,
            201
          );
        }
        if (pathname === "/api/finance/budgets" && method === "GET") {
          return jsonResponse(await listBudgets(env, tz), cors);
        }
        if (pathname === "/api/finance/budgets" && method === "PUT") {
          return jsonResponse(await upsertBudget(request, env, tz), cors);
        }
        const budgetId = matchId(pathname, /^\/api\/finance\/budgets\/(\d+)$/);
        if (budgetId && method === "DELETE") {
          return jsonResponse(await deleteBudget(env, budgetId), cors);
        }
        if (pathname === "/api/finance/goals" && method === "GET") {
          return jsonResponse(await listGoals(env), cors);
        }
        if (pathname === "/api/finance/goals" && method === "POST") {
          return jsonResponse(
            await idempotent(request, env, "POST /api/finance/goals", () =>
              createGoal(request, env)
            ),
            cors,
            201
          );
        }
        const goalContributeId = matchId(
          pathname,
          /^\/api\/finance\/goals\/(\d+)\/contribute$/
        );
        if (goalContributeId && method === "POST") {
          return jsonResponse(
            await contributeGoal(request, env, goalContributeId, tz),
            cors,
            201
          );
        }
        const goalId = matchId(pathname, /^\/api\/finance\/goals\/(\d+)$/);
        if (goalId) {
          if (method === "PATCH")
            return jsonResponse(await updateGoal(request, env, goalId), cors);
          if (method === "DELETE")
            return jsonResponse(await deleteGoal(env, goalId), cors);
        }
        if (pathname === "/api/finance/recurring" && method === "GET") {
          return jsonResponse(await listRecurringFinance(env, tz), cors);
        }
        if (pathname === "/api/finance/recurring/materialize" && method === "POST") {
          return jsonResponse(await materializeRecurringFinance(env, tz), cors);
        }
        const finId = matchId(pathname, /^\/api\/finance\/(\d+)$/);
        if (finId) {
          if (method === "PATCH") return jsonResponse(await updateFinance(request, env, finId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteFinance(env, finId), cors);
        }

        // --- Backups ---
        if (pathname === "/api/backups" && method === "GET") {
          return jsonResponse(await listBackupRuns(env), cors);
        }
        if (pathname === "/api/backups/status" && method === "GET") {
          return jsonResponse(await getBackupStatus(env), cors);
        }
        if (pathname === "/api/backups/run" && method === "POST") {
          const result = await runFullBackup(env, "api", true);
          return jsonResponse(result, cors, result.ok ? 200 : 502);
        }

        // --- AI Pattern-Mining (Gemini Interactions API) ---
        if (pathname === "/api/ai/preview" && method === "GET") {
          return jsonResponse(await previewAiPayload(request, env, tz), cors);
        }
        if (pathname === "/api/ai/reports" && method === "GET") {
          return jsonResponse(await listAiReports(env), cors);
        }
        if (pathname === "/api/ai/analyze" && method === "POST") {
          const body = await parseBody(request, aiAnalyzeRequestSchema);
          return jsonResponse(
            await runAiAnalysis(env, body.days, body.focus, tz, {
              dataLevel: body.data_level,
              force: body.force,
            }),
            cors,
            201
          );
        }
        if (pathname === "/api/settings/ai-data-level" && method === "GET") {
          return jsonResponse({ ok: true, level: await getAiDataLevel(env) }, cors);
        }
        if (pathname === "/api/settings/ai-data-level" && method === "PUT") {
          const body = await parseBody(request, aiDataLevelSchema);
          return jsonResponse(await setAiDataLevel(env, body.level), cors);
        }
        const aiReportId = matchId(pathname, /^\/api\/ai\/reports\/(\d+)$/);
        if (aiReportId && method === "DELETE") {
          return jsonResponse(await deleteAiReport(env, parsePositiveIntId(aiReportId)), cors);
        }

        throw new AppError("مسیر یافت نشد", 404, "NOT_FOUND");
      } catch (err) {
        const { status, body } = safeErrorPayload(err);
        logEvent(status >= 500 ? "error" : "warn", "api_request_failed", {
          request_id: requestId,
          method,
          route: pathname,
          status,
          code: body.code,
          ...(status >= 500 ? errorFields(err) : {}),
        });
        return jsonResponse(body, { ...cors, "X-Request-Id": requestId }, status);
      }
    }

    return jsonResponse({ ok: false, error: "Not found", code: "NOT_FOUND" }, cors, 404);
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    // 15-minute reminder cron (phase 13) vs the nightly backup cron.
    if (event.cron === "*/15 * * * *") {
      ctx.waitUntil(
        runBotReminders(env).catch((err) =>
          logEvent("error", "cron_reminders_failed", errorFields(err))
        )
      );
      return;
    }
    ctx.waitUntil(
      (async () => {
        const [backup, cleanup, housekeeping] = await Promise.allSettled([
          runFullBackup(env, "cron", true),
          cleanupIdempotencyKeys(env, 7),
          runDailyHousekeeping(env),
        ]);
        if (housekeeping.status === "rejected") {
          logEvent("error", "cron_housekeeping_failed", errorFields(housekeeping.reason));
        }
        if (backup.status === "rejected") {
          logEvent("error", "cron_backup_failed", errorFields(backup.reason));
        }
        if (cleanup.status === "rejected") {
          logEvent("error", "cron_idempotency_cleanup_failed", errorFields(cleanup.reason));
        } else {
          logEvent("info", "cron_idempotency_cleanup", { deleted: cleanup.value });
        }
      })()
    );
  },
};
