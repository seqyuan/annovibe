/**
 * Sliding-window rate limiter for login attempts.
 *
 * Two independent counters:
 *   - per-IP: 5 failures in 5 minutes → 15 minute lockout
 *   - global: 10 failures in 1 hour → 30 minute lockout
 *
 * State is process-local. Restart resets counters — acceptable
 * for a single-user web app where lockouts are short-lived.
 */

interface Counter {
  failures: number[];
  lockedUntil: number;
}

const IP_WINDOW_MS = 5 * 60 * 1000;
const IP_THRESHOLD = 5;
const IP_LOCKOUT_MS = 15 * 60 * 1000;

const GLOBAL_WINDOW_MS = 60 * 60 * 1000;
const GLOBAL_THRESHOLD = 10;
const GLOBAL_LOCKOUT_MS = 30 * 60 * 1000;

const ipState = new Map<string, Counter>();
let globalCounter: Counter = { failures: [], lockedUntil: 0 };

function ensureCounter(): Counter {
  return { failures: [], lockedUntil: 0 };
}

function prune(counter: Counter, now: number, windowMs: number): void {
  while (counter.failures.length > 0 && now - counter.failures[0] > windowMs) {
    counter.failures.shift();
  }
}

function checkCounter(counter: Counter, now: number, windowMs: number, threshold: number, lockoutMs: number): boolean {
  if (counter.lockedUntil > now) return false; // still locked
  prune(counter, now, windowMs);
  if (counter.failures.length >= threshold) {
    counter.lockedUntil = now + lockoutMs;
    return false;
  }
  return true;
}

export function checkLoginAllowed(ip: string): boolean {
  const now = Date.now();

  // Global lock
  if (!checkCounter(globalCounter, now, GLOBAL_WINDOW_MS, GLOBAL_THRESHOLD, GLOBAL_LOCKOUT_MS)) {
    return false;
  }

  // Per-IP lock
  const counter = ipState.get(ip) ?? ensureCounter();
  if (!checkCounter(counter, now, IP_WINDOW_MS, IP_THRESHOLD, IP_LOCKOUT_MS)) {
    ipState.set(ip, counter);
    return false;
  }

  ipState.set(ip, counter);
  return true;
}

export function recordLoginFailure(ip: string): void {
  const now = Date.now();
  const counter = ipState.get(ip) ?? ensureCounter();
  counter.failures.push(now);
  ipState.set(ip, counter);

  globalCounter.failures.push(now);
}

export function recordLoginSuccess(ip: string): void {
  // Clear failures for this IP on success
  ipState.delete(ip);
  // Also prune global (don't fully clear — keep the window valid)
  prune(globalCounter, Date.now(), GLOBAL_WINDOW_MS);
}
