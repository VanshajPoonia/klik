import { NextResponse } from "next/server";
import { drainJobs, pruneFinishedJobs } from "@/lib/job-runner";
import { scheduleDailyJobs } from "@/lib/jobs";
import { reportError } from "@/lib/observability";

export const runtime = "nodejs";
export const maxDuration = 800;

function isAuthorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && request.headers.get("authorization") === `Bearer ${secret}`);
}

/**
 * The job queue's backstop. Vercel's cron hits this every three hours, so a missed
 * kick, a retry or a job due later (a 9am recap) waits three hours at most. Daily work is
 * scheduled once per UTC day, from 04:00, after the backup sweep and the purge.
 *
 * Runs the drain inside the request rather than after it, so the response can
 * say what happened. A cron that only ever reports success cannot tell "nothing
 * to do" from "stopped working".
 */
export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const scheduled = new Date().getUTCHours() >= 4 ? await scheduleDailyJobs() : [];
    const pruned = await pruneFinishedJobs();
    const drain = await drainJobs({ budgetMs: 740_000 });
    return NextResponse.json({ ok: true, scheduled, pruned, ...drain });
  } catch (error) {
    reportError("jobs.cron_failed", error);
    return NextResponse.json({ error: "Job cron failed" }, { status: 500 });
  }
}
