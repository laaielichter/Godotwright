import { constants } from "node:os";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Runs `cleanup` when this process ends: at a normal exit, and on SIGINT, SIGTERM or SIGHUP, which end Node without an
 * 'exit' event (an MCP client stops a stdio server with SIGTERM). Returns the function that arms it; call that whenever
 * there is something to clean up (it is cheap when armed already).
 *
 * The signal handlers keep the rule lsp/server.ts follows, so every module's cleanup runs: a handler removes itself once
 * it has run, and the last one sends the signal again, so the process still ends as the signal would have ended it. A
 * listener someone else added to keep the process alive keeps it alive; the handler is armed again on the next call.
 * Nothing is printed.
 */
export function cleanupOnEnd(cleanup: () => void): () => void {
  let exitHook = false;
  const armed = new Set<NodeJS.Signals>();
  const run = () => {
    try {
      cleanup();
    } catch {
      // Ending anyway.
    }
  };
  return () => {
    if (!exitHook) {
      exitHook = true;
      process.once("exit", run);
    }
    for (const signal of SIGNALS) {
      if (armed.has(signal)) continue;
      armed.add(signal);
      const onSignal = () => {
        process.removeListener(signal, onSignal);
        armed.delete(signal);
        run();
        if (process.listenerCount(signal) > 0) return;
        try {
          process.kill(process.pid, signal);
        } catch {
          process.exit(128 + (constants.signals[signal] ?? 0));
        }
      };
      process.on(signal, onSignal);
    }
  };
}
