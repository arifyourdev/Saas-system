'use client';

import './globals.css';

/** When even the frame around every page failed. Uses nothing that could be part of the problem. */
export default function GlobalError() {
  return (
    <html lang="en">
      <body>
        <title>Something went wrong</title>
        <main className="mx-auto grid w-full max-w-md gap-4 px-4 py-24">
          <h1 className="text-xl font-semibold tracking-tight">Something went wrong</h1>
          <p className="text-ink-soft">
            Reload the page. If this stays, come back in a few minutes. What you saved is safe.
          </p>
        </main>
      </body>
    </html>
  );
}
