import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acquireBestPosition,
  resolveAcceptableAccuracyMeters,
} from '../utils/geofenceLocation.ts';

type WatchSuccess = (position: GeolocationPosition) => void;
type WatchError = (error: GeolocationPositionError) => void;

function makePosition(accuracy: number, latitude = 14.5995, longitude = 120.9842): GeolocationPosition {
  return {
    coords: {
      latitude,
      longitude,
      accuracy,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
      toJSON: () => ({}),
    },
    timestamp: Date.now(),
    toJSON: () => ({}),
  };
}

function createMockGeolocation(watchIdToReturn = 7) {
  let onSuccess: WatchSuccess | null = null;
  let onError: WatchError | null = null;
  let lastOptions: PositionOptions | undefined;
  const clearedIds: number[] = [];

  const geolocation: Pick<Geolocation, 'watchPosition' | 'clearWatch'> = {
    watchPosition(success, error, options) {
      onSuccess = success;
      onError = error ?? null;
      lastOptions = options;
      return watchIdToReturn;
    },
    clearWatch(id) {
      clearedIds.push(id);
    },
  };

  return {
    geolocation,
    emit(accuracy: number, latitude = 14.5995, longitude = 120.9842) {
      onSuccess?.(makePosition(accuracy, latitude, longitude));
    },
    emitError() {
      onError?.({
        code: 2,
        message: 'Position unavailable',
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      });
    },
    get lastOptions() {
      return lastOptions;
    },
    clearedIds,
  };
}

test('resolveAcceptableAccuracyMeters clamps radius into [50, 100] with 50 m default', () => {
  assert.equal(resolveAcceptableAccuracyMeters(undefined), 50);
  assert.equal(resolveAcceptableAccuracyMeters(null), 50);
  assert.equal(resolveAcceptableAccuracyMeters(0), 50);
  assert.equal(resolveAcceptableAccuracyMeters(49), 50);
  assert.equal(resolveAcceptableAccuracyMeters(Number.NaN), 50);
  assert.equal(resolveAcceptableAccuracyMeters(50), 50);
  assert.equal(resolveAcceptableAccuracyMeters(75), 75);
  assert.equal(resolveAcceptableAccuracyMeters(100), 100);
  assert.equal(resolveAcceptableAccuracyMeters(500), 100);
});

test('acquireBestPosition resolves immediately on <= 30 m reading and clears watch', async () => {
  const mock = createMockGeolocation(11);
  const progress: number[] = [];
  const start = Date.now();

  const promise = acquireBestPosition(
    acc => progress.push(acc),
    () => {},
    {
      geolocation: mock.geolocation,
      settleMs: 40,
      coarseMs: 60,
      maxWaitMs: 200,
    },
  );

  mock.emit(24, 14.6, 120.98);
  const reading = await promise;
  const elapsed = Date.now() - start;

  assert.deepEqual(reading, { latitude: 14.6, longitude: 120.98, accuracy: 24 });
  assert.deepEqual(progress, [24]);
  assert.deepEqual(mock.clearedIds, [11]);
  assert.ok(elapsed < 40, `Expected immediate completion, got ${elapsed}ms`);
});

test('acquireBestPosition uses target-aware settle for 100 m geofence and keeps sharper reading', async () => {
  const mock = createMockGeolocation(12);
  const progress: number[] = [];
  const start = Date.now();

  const promise = acquireBestPosition(
    acc => progress.push(acc),
    () => {},
    {
      geolocation: mock.geolocation,
      geofenceRadiusMeters: 100,
      settleMs: 40,
      coarseMs: 60,
      maxWaitMs: 200,
    },
  );

  mock.emit(65, 14.61, 120.99);
  setTimeout(() => mock.emit(45, 14.62, 120.97), 15);

  const reading = await promise;
  const elapsed = Date.now() - start;

  assert.deepEqual(reading, { latitude: 14.62, longitude: 120.97, accuracy: 45 });
  assert.deepEqual(progress, [65, 45]);
  assert.deepEqual(mock.clearedIds, [12]);
  assert.ok(elapsed >= 30 && elapsed < 150, `Expected settle completion near 40ms, got ${elapsed}ms`);
});

test('acquireBestPosition respects smaller 50 m geofence radius before starting settle', async () => {
  const mock = createMockGeolocation(13);
  const start = Date.now();

  const promise = acquireBestPosition(
    () => {},
    () => {},
    {
      geolocation: mock.geolocation,
      geofenceRadiusMeters: 50,
      settleMs: 40,
      coarseMs: 60,
      maxWaitMs: 200,
    },
  );

  // 65 m is above 50 m acceptable threshold, so settle timer must NOT start yet.
  mock.emit(65);
  // Arrives after 55 ms (> settleMs of 40 ms): if 65 m had triggered settle, promise would already have resolved at 65 m.
  setTimeout(() => mock.emit(42, 14.63, 120.96), 55);

  const reading = await promise;
  const elapsed = Date.now() - start;

  assert.deepEqual(reading, { latitude: 14.63, longitude: 120.96, accuracy: 42 });
  assert.deepEqual(mock.clearedIds, [13]);
  assert.ok(elapsed >= 80 && elapsed < 180, `Expected settle after 42 m reading, got ${elapsed}ms`);
});

test('acquireBestPosition exits at coarseMs when readings stay > 1000 m', async () => {
  const mock = createMockGeolocation(14);
  const start = Date.now();

  const promise = acquireBestPosition(
    () => {},
    () => {},
    {
      geolocation: mock.geolocation,
      settleMs: 40,
      coarseMs: 60,
      maxWaitMs: 200,
    },
  );

  mock.emit(1500, 14.64, 120.95);
  const reading = await promise;
  const elapsed = Date.now() - start;

  assert.deepEqual(reading, { latitude: 14.64, longitude: 120.95, accuracy: 1500 });
  assert.deepEqual(mock.clearedIds, [14]);
  assert.ok(elapsed >= 45 && elapsed < 160, `Expected coarse cutoff near 60ms, got ${elapsed}ms`);
});

test('acquireBestPosition returns best reading or null at maxWaitMs hard cap', async () => {
  const mockWithReading = createMockGeolocation(15);
  const promiseWithReading = acquireBestPosition(
    () => {},
    () => {},
    {
      geolocation: mockWithReading.geolocation,
      geofenceRadiusMeters: 50,
      settleMs: 40,
      coarseMs: 60,
      maxWaitMs: 120,
    },
  );
  // 200 m is > 50 m (no settle) and <= 1000 m (no coarse cutoff), so waits for maxWaitMs.
  mockWithReading.emit(200, 14.65, 120.94);
  const best = await promiseWithReading;
  assert.deepEqual(best, { latitude: 14.65, longitude: 120.94, accuracy: 200 });
  assert.deepEqual(mockWithReading.clearedIds, [15]);

  const mockEmpty = createMockGeolocation(16);
  const empty = await acquireBestPosition(
    () => {},
    () => {},
    {
      geolocation: mockEmpty.geolocation,
      settleMs: 40,
      coarseMs: 60,
      maxWaitMs: 80,
    },
  );
  assert.equal(empty, null);
  assert.deepEqual(mockEmpty.clearedIds, [16]);
});

test('acquireBestPosition cancel callback resolves null and clears watch', async () => {
  const mock = createMockGeolocation(17);
  let cancelFn: (() => void) | null = null;

  const promise = acquireBestPosition(
    () => {},
    cancel => { cancelFn = cancel; },
    {
      geolocation: mock.geolocation,
      settleMs: 40,
      coarseMs: 60,
      maxWaitMs: 200,
    },
  );

  assert.equal(typeof cancelFn, 'function');
  cancelFn!();

  const reading = await promise;
  assert.equal(reading, null);
  assert.deepEqual(mock.clearedIds, [17]);
  assert.equal(cancelFn, null);
});

test('acquireBestPosition passes default watchPosition options { enableHighAccuracy: true, maximumAge: 5000 }', async () => {
  const mock = createMockGeolocation(18);
  const promise = acquireBestPosition(
    () => {},
    () => {},
    {
      geolocation: mock.geolocation,
      settleMs: 40,
      coarseMs: 60,
      maxWaitMs: 200,
    },
  );

  mock.emit(20);
  await promise;

  assert.deepEqual(mock.lastOptions, { enableHighAccuracy: true, maximumAge: 5000 });
});

test('acquireBestPosition clears watch ID 0 when watchPosition invokes success synchronously with <= 30 m', async () => {
  const clearedIds: number[] = [];
  const syncGeo: Pick<Geolocation, 'watchPosition' | 'clearWatch'> = {
    watchPosition(success) {
      success(makePosition(18, 14.66, 120.93));
      return 0;
    },
    clearWatch(id) {
      clearedIds.push(id);
    },
  };

  const reading = await acquireBestPosition(
    () => {},
    () => {},
    {
      geolocation: syncGeo,
      settleMs: 40,
      coarseMs: 60,
      maxWaitMs: 200,
    },
  );

  assert.deepEqual(reading, { latitude: 14.66, longitude: 120.93, accuracy: 18 });
  assert.deepEqual(clearedIds, [0]);
});
