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
import { handleMuseRequest } from "./routes/muse.ts";
import { createMeal, deleteMeal, listMeals, updateMeal } from "./routes/meals.ts";
import { restoreResource } from "./routes/restore.ts";
import { createSleep, deleteSleep, listSleep, updateSleep } from "./routes/sleep.ts";
import { createTask, deleteTask, listTasks, updateTask } from "./routes/tasks.ts";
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
  generateTradesCsv,
  getTradingStats,
  listTrades,
  listTransfers,
  listVariables,
  updateTrade,
  updateTradingAccount,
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
      return jsonResponse({ ok: true, service: "life-tracker-api", version: "2.0.0" }, cors);
    }

    // Telegram Bot Webhook (protected by X-Telegram-Bot-Api-Secret-Token + user allowlist)
    if (pathname === "/bot" && method === "POST") {
      return handleBotWebhook(request, env, ctx);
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
        const mealId = matchId(pathname, /^\/api\/meals\/(\d+)$/);
        if (mealId) {
          if (method === "PATCH") return jsonResponse(await updateMeal(request, env, mealId, tz), cors);
          if (method === "DELETE") return jsonResponse(await deleteMeal(env, mealId), cors);
        }

        // --- Workouts ---
        if (pathname === "/api/workout/active" && method === "GET") {
          return jsonResponse(await getActiveWorkout(env), cors);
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
          return jsonResponse(await getTradingStats(env), cors);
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

  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        const [backup, cleanup] = await Promise.allSettled([
          runFullBackup(env, "cron", true),
          cleanupIdempotencyKeys(env, 7),
        ]);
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
