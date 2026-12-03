let lastAt = 0;

export function touch(now = Date.now()) {
  lastAt = now;
}

export function idleFor(ms: number, now = Date.now()) {
  return now - lastAt >= ms;
}

export function resetActivity() {
  lastAt = 0;
}
