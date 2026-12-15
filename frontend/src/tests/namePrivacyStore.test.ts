import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// 15.2 Student name privacy: the shown-names store in NamePrivacyToggle.tsx. The component file is .tsx, which the node test
// runner cannot import, so the store part (from `const KEY` up to the tone styles) is cut out, transpiled and run against
// a fake window and localStorage. Each run is a fresh "module load".
const KEY = 'dentisys_student_names_shown';
const VERIFIED_KEY = 'dentisys_student_names_verified';
const REVEALED_KEY = 'dentisys_student_names_revealed';
const ACTIVITY_KEY = 'dentisys_auth_last_activity_at';
const MINUTE = 60 * 1000;

const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../components/NamePrivacyToggle.tsx'), 'utf8');
const storeSource = source.slice(source.indexOf('const KEY ='), source.indexOf('/** Faculty green for Faculty'));
const compiled = ts.transpileModule(storeSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

type RequestDetail = { mode: 'all' | 'single'; studentKey?: string; resolve: (ok: boolean) => void };
type Store = {
  clearStudentNamesShown: () => void;
  ensureStudentNamesShown: () => Promise<boolean>;
  requestShowStudent: (studentKey: string) => Promise<boolean>;
  requestShowAllNames: () => Promise<boolean>;
  revealStudentKey: (studentKey: string) => void;
  hideStudentKey: (studentKey: string) => void;
  isStudentKeyShown: (studentKey: string) => boolean;
  isStudentNamesVerified: () => boolean;
  getRevealedStudentKeys: () => string[];
};

function loadStore(local: Record<string, string>, now = Date.now()) {
  const clock = { now };
  const storage = {
    getItem: (key: string) => (key in local ? local[key] : null),
    setItem: (key: string, value: string) => { local[key] = value; },
    removeItem: (key: string) => { delete local[key]; },
  };
  const events: string[] = [];
  const requests: RequestDetail[] = [];
  const timers: Array<{ run: () => void; ms: number }> = [];
  const fakeWindow = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: (event: Event) => {
      events.push(event.type);
      const detail = (event as CustomEvent<unknown>).detail;
      if (event.type === 'dentisys-student-names-request') {
        if (typeof detail === 'function') {
          requests.push({ mode: 'all', resolve: detail as (ok: boolean) => void });
        } else if (detail && typeof detail === 'object' && 'resolve' in detail) {
          requests.push(detail as RequestDetail);
        }
      }
      return true;
    },
    setInterval: (run: () => void, ms: number) => { timers.push({ run, ms }); return timers.length; },
  };
  class FakeDate extends Date {
    static now() { return clock.now; }
  }
  const exports: Record<string, unknown> = {};
  new Function('exports', 'window', 'localStorage', 'Date', 'useSyncExternalStore', compiled)(exports, fakeWindow, storage, FakeDate, () => false);
  return { store: exports as unknown as Store, local, events, requests, timers, clock };
}

test('names shown with a fresh activity time stay shown at module load', () => {
  const now = Date.now();
  const { local } = loadStore({ [KEY]: '1', [ACTIVITY_KEY]: String(now - 5 * MINUTE) }, now);
  assert.equal(local[KEY], '1');
});

test('names shown with an activity time 15 minutes old or more are cleared at module load', () => {
  const now = Date.now();
  assert.equal(loadStore({ [KEY]: '1', [ACTIVITY_KEY]: String(now - 15 * MINUTE) }, now).local[KEY], undefined);
  assert.equal(loadStore({ [KEY]: '1', [ACTIVITY_KEY]: String(now - 14 * MINUTE - 59 * 1000) }, now).local[KEY], '1');
  assert.equal(loadStore({ [KEY]: '1', [ACTIVITY_KEY]: String(now - 3 * 60 * MINUTE) }, now).local[KEY], undefined);
});

test('names shown with a missing or unreadable activity time are cleared at module load', () => {
  const now = Date.now();
  assert.equal(loadStore({ [KEY]: '1' }, now).local[KEY], undefined);
  assert.equal(loadStore({ [KEY]: '1', [ACTIVITY_KEY]: 'not-a-number' }, now).local[KEY], undefined);
  assert.equal(loadStore({ [KEY]: '1', [ACTIVITY_KEY]: '0' }, now).local[KEY], undefined);
});

test('hidden names stay hidden and an old activity time is left alone at module load', () => {
  const now = Date.now();
  const { local, events } = loadStore({ [ACTIVITY_KEY]: String(now - 60 * MINUTE) }, now);
  assert.equal(local[KEY], undefined);
  assert.deepEqual(events, []);
});

test('the idle check runs again every 15 seconds and clears names once the activity time lapses', () => {
  const now = Date.now();
  const { timers, events, local, clock } = loadStore({ [KEY]: '1', [ACTIVITY_KEY]: String(now) }, now);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 15 * 1000);
  clock.now = now + 14 * MINUTE;
  timers[0].run();
  assert.equal(local[KEY], '1');
  clock.now = now + 15 * MINUTE;
  timers[0].run();
  assert.equal(local[KEY], undefined);
  assert.deepEqual(events, ['dentisys-student-names']);
});

test('clearStudentNamesShown hides the names and tells the page', () => {
  const now = Date.now();
  const { store, local, events } = loadStore({ [KEY]: '1', [ACTIVITY_KEY]: String(now) }, now);
  store.clearStudentNamesShown();
  assert.equal(local[KEY], undefined);
  assert.deepEqual(events, ['dentisys-student-names']);
});

test('ensureStudentNamesShown resolves true at once when names are shown and asks for nothing', async () => {
  const now = Date.now();
  const { store, requests } = loadStore({ [KEY]: '1', [ACTIVITY_KEY]: String(now) }, now);
  assert.equal(await store.ensureStudentNamesShown(), true);
  assert.equal(requests.length, 0);
});

test('ensureStudentNamesShown asks the dialog while names are hidden and resolves with its answer', async () => {
  const { store, requests } = loadStore({});
  const cancelled = store.ensureStudentNamesShown();
  assert.equal(requests.length, 1);
  requests[0].resolve(false);
  assert.equal(await cancelled, false);
  const confirmed = store.ensureStudentNamesShown();
  assert.equal(requests.length, 2);
  requests[1].resolve(true);
  assert.equal(await confirmed, true);
});

test('requestShowStudent prompts when unverified and reveals only that student without setting bulk allShown', async () => {
  const { store, local, requests } = loadStore({});
  const pending = store.requestShowStudent('701');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].mode, 'single');
  assert.equal(requests[0].studentKey, '701');
  store.revealStudentKey('701');
  requests[0].resolve(true);
  assert.equal(await pending, true);
  assert.equal(local[KEY], undefined);
  assert.equal(local[VERIFIED_KEY], '1');
  assert.equal(store.isStudentNamesVerified(), true);
  assert.equal(store.isStudentKeyShown('701'), true);
  assert.equal(store.isStudentKeyShown('702'), false);
  assert.deepEqual(store.getRevealedStudentKeys(), ['701']);
});

test('requestShowStudent reveals a second student immediately while verified without re-prompting', async () => {
  const now = Date.now();
  const { store, requests } = loadStore({ [VERIFIED_KEY]: '1', [REVEALED_KEY]: JSON.stringify(['701']), [ACTIVITY_KEY]: String(now) }, now);
  assert.equal(await store.requestShowStudent('702'), true);
  assert.equal(requests.length, 0);
  assert.equal(store.isStudentKeyShown('701'), true);
  assert.equal(store.isStudentKeyShown('702'), true);
  assert.equal(store.isStudentKeyShown('703'), false);
});

test('hideStudentKey re-hides only that student while keeping other revealed students and verified state', () => {
  const now = Date.now();
  const { store, local } = loadStore({ [VERIFIED_KEY]: '1', [REVEALED_KEY]: JSON.stringify(['701', '702']), [ACTIVITY_KEY]: String(now) }, now);
  store.hideStudentKey('701');
  assert.equal(store.isStudentKeyShown('701'), false);
  assert.equal(store.isStudentKeyShown('702'), true);
  assert.equal(local[VERIFIED_KEY], '1');
});

test('clearStudentNamesShown and 15-minute idle expiry clear bulk mode, revealed keys, and verified flag', () => {
  const now = Date.now();
  const cleared = loadStore({ [KEY]: '1', [VERIFIED_KEY]: '1', [REVEALED_KEY]: JSON.stringify(['701']), [ACTIVITY_KEY]: String(now) }, now);
  cleared.store.clearStudentNamesShown();
  assert.equal(cleared.local[KEY], undefined);
  assert.equal(cleared.local[VERIFIED_KEY], undefined);
  assert.equal(cleared.local[REVEALED_KEY], undefined);

  const expired = loadStore({ [VERIFIED_KEY]: '1', [REVEALED_KEY]: JSON.stringify(['701']), [ACTIVITY_KEY]: String(now - 15 * MINUTE) }, now);
  assert.equal(expired.local[VERIFIED_KEY], undefined);
  assert.equal(expired.local[REVEALED_KEY], undefined);
  assert.equal(expired.store.isStudentNamesVerified(), false);
  assert.equal(expired.store.isStudentKeyShown('701'), false);
});

test('ensureStudentNamesShown resolves true immediately when verified even without bulk allShown', async () => {
  const now = Date.now();
  const { store, requests } = loadStore({ [VERIFIED_KEY]: '1', [ACTIVITY_KEY]: String(now) }, now);
  const promise = store.ensureStudentNamesShown();
  assert.equal(requests.length, 0);
  assert.equal(await promise, true);
});
