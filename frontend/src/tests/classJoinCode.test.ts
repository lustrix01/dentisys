import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearJoinReturn,
  formatJoinCode,
  joinCodeFromSearch,
  normalizeJoinCode,
  peekJoinReturn,
  rememberJoinReturn,
  resolvePostLoginPath,
  typedJoinCode,
} from '../utils/classJoinCode.ts';

test('normalizes case, spaces and dashes', () => {
  for (const input of ['K7M-4QX', 'k7m4qx', ' k7m 4qx ']) assert.equal(normalizeJoinCode(input), 'K7M4QX');
});
test('rejects look-alikes and wrong lengths', () => {
  for (const input of ['', 'K7M4Q', 'K7M4QXX', 'K7M4Q0', 'K7M4QO', 'K7M4Q1', 'K7M4QI', 'K7M4QL']) assert.equal(normalizeJoinCode(input), '');
});
test('shows a code as XXX-XXX', () => {
  assert.equal(formatJoinCode('K7M4QX'), 'K7M-4QX');
});
test('cleans what is typed', () => {
  assert.equal(typedJoinCode('k7m-4qx99'), 'K7M4QX');
});
test('reads the join link prefill', () => {
  assert.equal(joinCodeFromSearch('?join=k7m4qx'), 'K7M4QX');
  assert.equal(joinCodeFromSearch(''), '');
});

function withMockSessionStorage(fn: () => void): void {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(key: string) { return store.has(key) ? store.get(key)! : null; },
    key(index: number) { return Array.from(store.keys())[index] ?? null; },
    removeItem(key: string) { store.delete(key); },
    setItem(key: string, value: string) { store.set(key, String(value)); },
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { value: mockStorage, configurable: true, writable: true });
  try {
    fn();
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, 'sessionStorage', descriptor);
    } else {
      delete (globalThis as { sessionStorage?: Storage }).sessionStorage;
    }
  }
}

test('9.41: rememberJoinReturn and peekJoinReturn accept plain and hyphenated join links and reject invalid ones', () => {
  withMockSessionStorage(() => {
    rememberJoinReturn('/student/classes?join=K7M4QX');
    assert.equal(peekJoinReturn(), '/student/classes?join=K7M4QX');

    clearJoinReturn();
    assert.equal(peekJoinReturn(), null);

    rememberJoinReturn('/student/classes?join=K7M-4QX');
    assert.equal(peekJoinReturn(), '/student/classes?join=K7M-4QX');

    clearJoinReturn();
    for (const invalid of [
      '/login?join=K7M4QX',
      '/student/classes?join=K7M_4QX',
      '/student/classes?join=K7M%204QX',
      '/student/classes?join=',
      '/student/classes?join=ABCDEFGHIJKLM',
      'https://evil.example/student/classes?join=K7M4QX',
    ]) {
      rememberJoinReturn(invalid);
      assert.equal(peekJoinReturn(), null, `should reject ${invalid}`);
    }
  });
});

test('9.41: resolvePostLoginPath routes student/secretary to stored join link, falls back cleanly, and clears for non-student roles', () => {
  withMockSessionStorage(() => {
    // Fallback when no join link is stored
    assert.equal(resolvePostLoginPath('student'), '/student/dashboard');
    assert.equal(resolvePostLoginPath('secretary'), '/');
    assert.equal(resolvePostLoginPath('faculty'), '/');
    assert.equal(resolvePostLoginPath('admin'), '/');
    assert.equal(resolvePostLoginPath('superadmin'), '/');

    // Stored join link is returned for student and secretary
    rememberJoinReturn('/student/classes?join=K7M-4QX');
    assert.equal(resolvePostLoginPath('student'), '/student/classes?join=K7M-4QX');
    assert.equal(peekJoinReturn(), '/student/classes?join=K7M-4QX');

    assert.equal(resolvePostLoginPath('secretary'), '/student/classes?join=K7M-4QX');
    assert.equal(peekJoinReturn(), '/student/classes?join=K7M-4QX');

    // Non-student/secretary roles clear the stored join link and return '/'
    for (const role of ['faculty', 'admin', 'superadmin'] as const) {
      rememberJoinReturn('/student/classes?join=K7M4QX');
      assert.equal(resolvePostLoginPath(role), '/');
      assert.equal(peekJoinReturn(), null, `should clear stored join link for ${role}`);
    }
  });
});
