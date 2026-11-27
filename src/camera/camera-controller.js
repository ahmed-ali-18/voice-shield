import { eventBus } from "../utils/event-bus.js";
import { createLogger } from "../utils/logger.js";
import { EVENTS, TARGET_FPS } from "../utils/constants.js";
import { watchTrack } from "../utils/track-watchdog.js";

const log = createLogger("camera");

/**
 * camera/ — single responsibility: own the webcam MediaStream and its
 * lifecycle (start/stop/errors). It does NOT know about MediaPipe, canvas
 * drawing, or the decision engine. vision/ (Module 3) will pull frames from
 * the same <video> element via getVideoElement() — camera/ just has to keep
 * that element fed with a live stream.
 */

const CAMERA_CONSTRAINTS = {
  video: {
    width: { ideal: 640 },
    height: { ideal: 480 },
    frameRate: { ideal: TARGET_FPS, max: TARGET_FPS },
    facingMode: "user",
  },
  audio: false,
};

let videoElement = null;
let mediaStream = null;
let isStarting = false;
let startPromise = null;
let startEpoch = 0;
let detachTrackWatchdog = null;

function friendlyErrorMessage(error) {
  switch (error.name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "Camera permission was denied. Allow camera access in the browser prompt and try again.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No camera device was found on this system.";
    case "NotReadableError":
    case "TrackStartError":
      return "The camera is already in use by another application.";
    case "OverconstrainedError":
      return "No camera on this device satisfies the requested resolution/frame rate.";
    case "SecurityError":
      return "Camera access is blocked by a security policy in this context.";
    default:
      return error.message || "Unknown camera error.";
  }
}

/**
 * Binds the <video> element this module streams into. Called once during
 * dashboard boot.
 */
export function bindVideoElement(element) {
  videoElement = element;
}

/** Exposed so vision/ (Module 3) can read frames from the exact same element. */
export function getVideoElement() {
  return videoElement;
}

export function isCameraActive() {
  return mediaStream !== null;
}

export async function startCamera() {
  if (isCameraActive()) return;
  // Two callers can race here (a new session starting while an old one is
  // still awaiting the permission prompt). Share the in-flight start instead
  // of returning early with no stream or opening a second capture.
  if (startPromise) return startPromise;
  if (!videoElement) {
    throw new Error("camera/: no <video> element bound — call bindVideoElement() first.");
  }

  const epoch = startEpoch;
  startPromise = (async () => {
    isStarting = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia(CAMERA_CONSTRAINTS);
      if (epoch !== startEpoch) {
        // stopCamera() was called while the permission prompt was open.
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mediaStream = stream;
      videoElement.srcObject = mediaStream;
      await videoElement.play();

      const [track] = mediaStream.getVideoTracks();
      const settings = track.getSettings();

      detachTrackWatchdog = watchTrack(track, {
        onEnded: () => {
          if (!mediaStream) return;
          const endedStream = mediaStream;
          mediaStream = null;
          detachTrackWatchdog = null;
          endedStream.getTracks().forEach((endedTrack) => endedTrack.stop());
          if (videoElement) videoElement.srcObject = null;
          log.warn("Camera track ended — the camera was revoked or disconnected.");
          eventBus.emit(EVENTS.CAMERA_ERROR, {
            message:
              "The camera stopped or was disconnected. Reconnect it and start the camera again.",
          });
        },
        onMute: () => log.warn("Camera track muted (temporary device interruption)."),
      });

      log.info("Camera started", settings);
      eventBus.emit(EVENTS.CAMERA_READY, {
        width: settings.width,
        height: settings.height,
        frameRate: settings.frameRate,
        deviceLabel: track.label || "Webcam",
      });
    } catch (error) {
      log.error("Failed to start camera", error);
      detachTrackWatchdog?.();
      detachTrackWatchdog = null;
      // `play()` can fail after getUserMedia succeeded; without this the camera
      // track stays live (and the LED stays on) with no owner.
      if (mediaStream) {
        mediaStream.getTracks().forEach((track) => track.stop());
        mediaStream = null;
      }
      if (videoElement) videoElement.srcObject = null;
      eventBus.emit(EVENTS.CAMERA_ERROR, { message: friendlyErrorMessage(error) });
      throw error;
    } finally {
      isStarting = false;
    }
  })();

  try {
    await startPromise;
  } finally {
    startPromise = null;
  }
}

export function stopCamera() {
  // Invalidate any pending getUserMedia before the early return.
  startEpoch += 1;
  if (!mediaStream) return;

  detachTrackWatchdog?.();
  detachTrackWatchdog = null;
  mediaStream.getTracks().forEach((track) => track.stop());
  mediaStream = null;
  if (videoElement) videoElement.srcObject = null;

  log.info("Camera stopped");
  eventBus.emit(EVENTS.CAMERA_STOPPED, {});
}

export async function toggleCamera() {
  if (isCameraActive()) {
    stopCamera();
  } else {
    await startCamera();
  }
}
