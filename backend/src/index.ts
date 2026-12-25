import type { Env, TradeExportMode } from "./types";
import { requireApiAuth } from "./lib/auth";
import { buildCorsHeaders, csvResponse, jsonResponse } from "./lib/cors";
import { AppError, safeErrorPayload } from "./lib/errors";
import { toLocalDate } from "./lib/time";
import { getAnalyticsDigest, getTodaySummary } from "./routes/analytics";
import { handleBotWebhook } from "./routes/bot";
import { createFinance, deleteFinance, listFinance, updateFinance } from "./routes/finance";
import { createMeal, deleteMeal, listMeals, updateMeal } from "./routes/meals";
import { createSleep, deleteSleep, listSleep, updateSleep } from "./routes/sleep";
import { createTask, deleteTask, listTasks, updateTask } from "./routes/tasks";
import {
  addTradeCheckin,
  addTradeExit,
  createTrade,
  createTransfer,
  createVariable,
  deleteTrade,
  deleteTradeExit,
  deleteTransfer,
  generateTradesCsv,
  getTradingStats,
  listTrades,
  listTransfers,
  listVariables,
  updateTrade,
  updateTradingAccount,
} from "./routes/trading";
import {
  addExercise,
  deleteExercise,
  deleteWorkout,
  endWorkout,
  getActiveWorkout,
  listWorkouts,
  startWorkout,
  updateExercise,
} from "./routes/workout";
import { listBackupRuns, runFullBackup } from "./services/backup";
import { aiAnalyzeRequestSchema, aiDataLevelSchema, deleteAiReport, getAiDataLevel, listAiReports, runAiAnalysis, setAiDataLevel } from "./services/ai";
import { parseBody, parsePositiveIntId } from "./lib/validation";
import { idempotent } from "./lib/idempotency";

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
    const tz = env.TIMEZONE || "Asia/Tehran";

    // Public health check (no sensitive data)
    if (pathname === "/health" && method === "GET") {
      return jsonResponse({ ok: true, service: "life-tracker-api", version: "2.0.0" }, cors);
    }

    // Telegram Bot Webhook (protected by X-Telegram-Bot-Api-Secret-Token + user allowlist)
    if (pathname === "/bot" && method === "POST") {
      return handleBotWebhook(request, env, ctx);
    }

    // All /api/* endpoints strictly require verified Telegram initData + allowed user ID
    if (pathname.startsWith("/api/")) {
      try {
        await requireApiAuth(request, env);

        // --- Summary & AI Digest ---
        if (pathname === "/api/summary" && method === "GET") {
          return jsonResponse(await getTodaySummary(env, tz), cors);
        }
        if (pathname === "/api/analytics/digest" && method === "GET") {
          return jsonResponse(await getAnalyticsDigest(request, env, tz), cors);
        }

        // --- Tasks ---
        if (pathname === "/api/tasks" && method === "GET") {
          return jsonResponse(await listTasks(request, env, tz), cors);
        }
        if (pathname === "/api/tasks" && method === "POST") {
          return jsonResponse(await idempotent(request, env, "POST /api/tasks", () => createTask(request, env, tz)), cors, 201);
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
          return jsonResponse(await idempotent(request, env, "POST /api/sleep", () => createSleep(request, env, tz)), cors, 201);
        }
        const sleepId = matchId(pathname, /^\/api\/sleep\/(\d+)$/);
        if (sleepId) {
          if (method === "PATCH") return jsonResponse(await updateSleep(request, env, sleepId), cors);
          if (method === "DELETE") return jsonResponse(await deleteSleep(env, sleepId), cors);
        }

        // --- Meals ---
        if (pathname === "/api/meals" && method === "GET") {
          return jsonResponse(await listMeals(request, env), cors);
        }
        if (pathname === "/api/meals" && method === "POST") {
          return jsonResponse(await idempotent(request, env, "POST /api/meals", () => createMeal(request, env, tz)), cors, 201);
        }
        const mealId = matchId(pathname, /^\/api\/meals\/(\d+)$/);
        if (mealId) {
          if (method === "PATCH") return jsonResponse(await updateMeal(request, env, mealId), cors);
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
          return jsonResponse(await idempotent(request, env, "POST /api/workout/start", () => startWorkout(request, env, tz)), cors, 201);
        }
        if (pathname === "/api/workout/end" && method === "POST") {
          return jsonResponse(await endWorkout(request, env), cors);
        }
        if (pathname === "/api/workout/exercise" && method === "POST") {
          return jsonResponse(await idempotent(request, env, "POST /api/workout/exercise", () => addExercise(request, env)), cors, 201);
        }
        const exId = matchId(pathname, /^\/api\/workout\/exercise\/(\d+)$/);
        if (exId) {
          if (method === "PATCH") return jsonResponse(await updateExercise(request, env, exId), cors);
          if (method === "DELETE") return jsonResponse(await deleteExercise(env, exId), cors);
        }
        const workoutId = matchId(pathname, /^\/api\/workouts\/(\d+)$/);
        if (workoutId && method === "DELETE") {
          return jsonResponse(await deleteWorkout(env, workoutId), cors);
        }

        // --- Trading ---
        if (pathname === "/api/trading/variables" && method === "GET") {
          return jsonResponse(await listVariables(env), cors);
        }
        if (pathname === "/api/trading/variables" && method === "POST") {
          return jsonResponse(await idempotent(request, env, "POST /api/trading/variables", () => createVariable(request, env)), cors, 201);
        }
        if (pathname === "/api/trading/stats" && method === "GET") {
          return jsonResponse(await getTradingStats(env), cors);
        }
        if (pathname === "/api/trading/account" && method === "PATCH") {
          return jsonResponse(await updateTradingAccount(request, env), cors);
        }
        if (pathname === "/api/trading/transfers" && method === "GET") {
          return jsonResponse(await listTransfers(env), cors);
        }
        if (pathname === "/api/trading/transfers" && method === "POST") {
          return jsonResponse(await idempotent(request, env, "POST /api/trading/transfers", () => createTransfer(request, env, tz)), cors, 201);
        }
        const transferId = matchId(pathname, /^\/api\/trading\/transfers\/(\d+)$/);
        if (transferId && method === "DELETE") {
          return jsonResponse(await deleteTransfer(env, transferId), cors);
        }

        if (pathname === "/api/trading/trades" && method === "GET") {
          return jsonResponse(await listTrades(request, env), cors);
        }
        if (pathname === "/api/trading/trades" && method === "POST") {
          return jsonResponse(await idempotent(request, env, "POST /api/trading/trades", () => createTrade(request, env, tz)), cors, 201);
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
          return jsonResponse(await idempotent(request, env, `POST /api/trading/trades/${tradeExitId}/exits`, () => addTradeExit(request, env, tradeExitId, tz)), cors, 201);
        }
        const exitDelId = matchId(pathname, /^\/api\/trading\/exits\/(\d+)$/);
        if (exitDelId && method === "DELETE") {
          return jsonResponse(await deleteTradeExit(env, exitDelId), cors);
        }
        const tradeCheckinId = matchId(pathname, /^\/api\/trading\/trades\/(\d+)\/checkins$/);
        if (tradeCheckinId && method === "POST") {
          return jsonResponse(await idempotent(request, env, `POST /api/trading/trades/${tradeCheckinId}/checkins`, () => addTradeCheckin(request, env, tradeCheckinId, tz)), cors, 201);
        }
        const tradeId = matchId(pathname, /^\/api\/trading\/trades\/(\d+)$/);
        if (tradeId) {
          if (method === "PATCH") return jsonResponse(await updateTrade(request, env, tradeId), cors);
          if (method === "DELETE") return jsonResponse(await deleteTrade(env, tradeId), cors);
        }

        // --- Finance ---
        if (pathname === "/api/finance" && method === "GET") {
          return jsonResponse(await listFinance(request, env, tz), cors);
        }
        if (pathname === "/api/finance" && method === "POST") {
          return jsonResponse(await idempotent(request, env, "POST /api/finance", () => createFinance(request, env, tz)), cors, 201);
        }
        const finId = matchId(pathname, /^\/api\/finance\/(\d+)$/);
        if (finId) {
          if (method === "PATCH") return jsonResponse(await updateFinance(request, env, finId), cors);
          if (method === "DELETE") return jsonResponse(await deleteFinance(env, finId), cors);
        }

        // --- Backups ---
        if (pathname === "/api/backups" && method === "GET") {
          return jsonResponse(await listBackupRuns(env), cors);
        }
        if (pathname === "/api/backups/run" && method === "POST") {
          const result = await runFullBackup(env, "api", true);
          return jsonResponse(result, cors, result.ok ? 200 : 502);
        }

        // --- AI Pattern-Mining (Gemini Interactions API) ---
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
        return jsonResponse(body, cors, status);
      }
    }

    return jsonResponse({ ok: false, error: "Not found" }, cors, 404);
  },

  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runFullBackup(env, "cron", true));
  },
};
