"use client";

export default function ErrorBoundary({ reset }) {
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center px-4 text-center">
      <h2 className="text-xl font-semibold text-foreground">Something went wrong</h2>
      <p className="mt-2 max-w-md text-sm text-muted-foreground">
        Please reload the page or go back to continue.
      </p>
      <div className="mt-6 flex gap-3">
        <button
          type="button"
          onClick={() => window.history.back()}
          className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted"
        >
          Go Back
        </button>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-background hover:bg-foreground/90"
        >
          Reload Page
        </button>
      </div>
    </div>
  );
}
