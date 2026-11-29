/** Shown while a dashboard page loads, so the screen is never blank. */
export default function DashboardLoading() {
  return (
    <div className="min-h-screen px-6 py-10 md:px-10" role="status" aria-live="polite">
      <span className="sr-only">Loading</span>
      <div className="mx-auto max-w-4xl animate-pulse motion-reduce:animate-none" aria-hidden="true">
        <div className="mb-10 flex items-center justify-between">
          <div className="h-8 w-24 rounded-lg bg-canvas-line" />
          <div className="h-4 w-48 rounded bg-canvas-line" />
        </div>
        <div className="mb-8 space-y-3">
          <div className="h-7 w-48 rounded bg-canvas-line" />
          <div className="h-4 w-80 max-w-full rounded bg-canvas-line" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="h-44 rounded-2xl border border-canvas-line bg-canvas-raised" />
          <div className="h-44 rounded-2xl border border-canvas-line bg-canvas-raised" />
          <div className="h-44 rounded-2xl border border-canvas-line bg-canvas-raised" />
        </div>
      </div>
    </div>
  );
}
