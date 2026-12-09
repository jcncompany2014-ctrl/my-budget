/**
 * Change tracking for persisted keys.
 *
 * Background uploads (server backup, cloud mirror) used to find changes by
 * hashing every stored string on a timer — about 1.3 M characters every 20 s
 * with a year of rows. Every write goes through setStoredItem instead, which
 * bumps a generation counter per key here; a consumer remembers the
 * generations it has handled and only looks again when one moved.
 *
 * Counters live in memory: after a launch everything reads as unseen once,
 * and consumers fall back to their stored fingerprint for that first pass.
 */
const gens = new Map<string, number>();
let total = 0;

export function markDirty(key: string) {
  total++;
  gens.set(key, total);
}

/** Generation of the last write to `key` (0 = not written since launch). */
export function keyGeneration(key: string): number {
  return gens.get(key) ?? 0;
}

/** The highest generation among `keys` — compare with the one last handled. */
export function generationOf(keys: readonly string[]): number {
  let max = 0;
  for (const k of keys) {
    const g = gens.get(k);
    if (g !== undefined && g > max) max = g;
  }
  return max;
}

/** Keys written after generation `since`. */
export function changedSince(keys: readonly string[], since: number): string[] {
  return keys.filter((k) => (gens.get(k) ?? 0) > since);
}

/** Current global generation. */
export function currentGeneration(): number {
  return total;
}
