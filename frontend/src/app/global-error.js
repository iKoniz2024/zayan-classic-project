"use client";

export default function GlobalError() {
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col items-center justify-center bg-white px-4 text-center text-zinc-900">
        <h2 className="text-xl font-semibold">Something went wrong</h2>
        <p className="mt-2 max-w-md text-sm text-zinc-600">
          Please reload the page or go back to continue.
        </p>
        <div className="mt-6 flex gap-3">
          <button
            type="button"
            onClick={() => window.history.back()}
            className="rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium"
          >
            Go Back
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white"
          >
            Reload Page
          </button>
        </div>
      </body>
    </html>
  );
}
