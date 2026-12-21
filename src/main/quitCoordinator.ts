export type QuitPhase = 'idle' | 'stopping' | 'stopped';

export type QuitEvent = {
  preventDefault(): void;
};

export type QuitCoordinatorOptions = {
  /** Synchronous flush that runs on every `before-quit` dispatch. */
  flush?: () => void;
  /** Returns asynchronous cleanup tasks that must finish before quitting. */
  prepareTasks: () => Array<Promise<unknown>>;
  /** Triggers Electron's quit once async cleanup finishes. */
  quit: () => void;
  /** Schedules `quit` on the next turn so `before-quit` unwinds first. */
  scheduleQuit?: (fn: () => void) => void;
};

/**
 * Coordinates Electron's `before-quit` lifecycle with an explicit 3-state
 * machine (`idle` -> `stopping` -> `stopped`):
 * - If no async cleanup is needed, quits immediately on the first call.
 * - If async cleanup is needed, holds the first quit AND any repeated
 *   `before-quit` fired while still stopping, then resumes `quit()` once.
 */
export function createQuitCoordinator(options: QuitCoordinatorOptions) {
  let phase: QuitPhase = 'idle';
  const scheduleQuit = options.scheduleQuit ?? ((fn) => { setImmediate(fn); });

  const handleBeforeQuit = (event: QuitEvent): void => {
    options.flush?.();
    if (phase === 'stopped') return;
    if (phase === 'stopping') {
      event.preventDefault();
      return;
    }
    const tasks = options.prepareTasks();
    if (tasks.length === 0) {
      phase = 'stopped';
      return;
    }
    phase = 'stopping';
    event.preventDefault();
    void Promise.all(tasks).finally(() => {
      phase = 'stopped';
      scheduleQuit(() => options.quit());
    });
  };

  return {
    get phase(): QuitPhase { return phase; },
    handleBeforeQuit,
  };
}
