/**
 * utils/guarded-loop.js — a requestAnimationFrame loop whose body is guarded.
 *
 * If `step` throws (WebGL context loss, a closed AudioContext, a MediaPipe
 * internal error), the loop must not keep running half-dead: the previous
 * implementation let the exception kill the rAF chain while the last metrics
 * stayed frozen, which could leave the gate ACTIVE. This helper stops on the
 * first error, invokes `onError` exactly once, and never reschedules.
 *
 * The scheduler is injectable so the behavior is unit-testable in Node without
 * a DOM or a real animation frame.
 */
export function runGuardedLoop(step, onError, scheduler) {
  const request =
    scheduler?.request ??
    ((callback) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(callback) : null));
  const cancel =
    scheduler?.cancel ??
    ((handle) => {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(handle);
    });

  let handle = null;
  let stopped = false;

  const tick = () => {
    if (stopped) return;
    try {
      step();
    } catch (error) {
      stopped = true;
      handle = null;
      onError?.(error);
      return;
    }
    if (!stopped) handle = request(tick);
  };

  handle = request(tick);

  return {
    stop() {
      stopped = true;
      if (handle !== null) {
        cancel(handle);
        handle = null;
      }
    },
    get stopped() {
      return stopped;
    },
  };
}
