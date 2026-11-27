/**
 * utils/track-watchdog.js — watches a MediaStreamTrack for device loss.
 *
 * A track that ends (permission revoked, device unplugged, grabbed by another
 * app) stops producing frames/samples. Without a listener the rest of the
 * engine keeps the last metrics forever, which can leave the gate ACTIVE.
 * `ended` is the authoritative signal; `mute` is logged only because browsers
 * also fire it for temporary interruptions (e.g. OS audio focus).
 *
 * `track.stop()` does not fire `ended` per spec, but some browsers have
 * historically fired it, so the callback is single-fire and idempotent.
 */
export function watchTrack(track, { onEnded, onMute } = {}) {
  if (!track || typeof track.addEventListener !== "function") {
    return () => {};
  }

  let fired = false;
  let detached = false;

  const detach = () => {
    if (detached) return;
    detached = true;
    try {
      track.removeEventListener("ended", handleEnded);
      track.removeEventListener("mute", handleMuteEvent);
    } catch {
      // Track may already be torn down; nothing to undo.
    }
  };

  const handleEnded = () => {
    if (fired) return;
    fired = true;
    detach();
    onEnded?.();
  };

  const handleMuteEvent = () => {
    onMute?.();
  };

  try {
    track.addEventListener("ended", handleEnded);
    track.addEventListener("mute", handleMuteEvent);
  } catch {
    return () => {};
  }

  return detach;
}
