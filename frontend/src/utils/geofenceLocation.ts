export type LocationReading = {
  latitude: number;
  longitude: number;
  accuracy: number;
};

export interface AcquirePositionOptions {
  geofenceRadiusMeters?: number | null;
  idealAccuracyMeters?: number;
  settleMs?: number;
  coarseMs?: number;
  maxWaitMs?: number;
  maximumAgeMs?: number;
  geolocation?: Pick<Geolocation, 'watchPosition' | 'clearWatch'> | null;
}

const DEFAULT_IDEAL_ACCURACY_METERS = 30;
const DEFAULT_SETTLE_MS = 1500;
const DEFAULT_COARSE_MS = 3000;
const DEFAULT_MAX_WAIT_MS = 8000;
const DEFAULT_MAXIMUM_AGE_MS = 5000;

export function resolveAcceptableAccuracyMeters(geofenceRadiusMeters?: number | null): number {
  if (
    typeof geofenceRadiusMeters === 'number'
    && Number.isFinite(geofenceRadiusMeters)
    && geofenceRadiusMeters >= 50
  ) {
    return Math.min(geofenceRadiusMeters, 100);
  }
  return 50;
}

/**
 * Watches GPS for up to 8 s and keeps the most accurate reading (ATT-002).
 * Stops immediately at <= 30 m, settles for 1.5 s after reaching acceptable accuracy
 * (50-100 m scaled to the session geofence radius), or exits at 3 s if readings remain
 * coarser than 1,000 m. Resolves null when no reading arrives or when cancelled.
 */
export function acquireBestPosition(
  onProgress: (accuracy: number) => void,
  registerCancel: (cancel: (() => void) | null) => void,
  options: AcquirePositionOptions = {},
): Promise<LocationReading | null> {
  const {
    geofenceRadiusMeters,
    idealAccuracyMeters = DEFAULT_IDEAL_ACCURACY_METERS,
    settleMs = DEFAULT_SETTLE_MS,
    coarseMs = DEFAULT_COARSE_MS,
    maxWaitMs = DEFAULT_MAX_WAIT_MS,
    maximumAgeMs = DEFAULT_MAXIMUM_AGE_MS,
    geolocation,
  } = options;

  const acceptableAccuracyMeters = resolveAcceptableAccuracyMeters(geofenceRadiusMeters);

  return new Promise(resolve => {
    const geo = geolocation !== undefined
      ? geolocation
      : (typeof navigator !== 'undefined' && 'geolocation' in navigator ? navigator.geolocation : null);

    if (!geo) {
      resolve(null);
      return;
    }

    let best: LocationReading | null = null;
    let watchId = -1;
    let finished = false;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (value: LocationReading | null): void => {
      if (finished) return;
      finished = true;
      clearTimeout(maxTimer);
      clearTimeout(coarseTimer);
      if (settleTimer !== null) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (watchId >= 0) geo.clearWatch(watchId);
      registerCancel(null);
      resolve(value);
    };

    const maxTimer = setTimeout(() => finish(best), maxWaitMs);
    const coarseTimer = setTimeout(() => {
      if (best && best.accuracy > 1000) finish(best);
    }, coarseMs);

    registerCancel(() => finish(null));

    watchId = geo.watchPosition(
      position => {
        if (finished) return;
        const { latitude, longitude, accuracy } = position.coords;
        if (!best || accuracy < best.accuracy) {
          best = { latitude, longitude, accuracy };
        }
        onProgress(best.accuracy);
        if (best.accuracy <= idealAccuracyMeters) {
          finish(best);
          return;
        }
        if (settleTimer === null && best.accuracy <= acceptableAccuracyMeters) {
          settleTimer = setTimeout(() => finish(best), settleMs);
        }
      },
      () => finish(best),
      { enableHighAccuracy: true, maximumAge: maximumAgeMs },
    );

    if (finished && watchId >= 0) geo.clearWatch(watchId);
  });
}
