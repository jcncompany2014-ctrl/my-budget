import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KEYS } from '@/lib/storage-keys';

describe('profile store', () => {
  beforeEach(() => vi.resetModules());

  it('reads what an earlier version stored, and anything malformed as no name', async () => {
    const { readProfile, normalizeProfile } = await import('@/lib/profile');
    expect(readProfile()).toEqual({ name: '' });
    window.localStorage.setItem(KEYS.profile, JSON.stringify({ name: '지은' }));
    expect(readProfile()).toEqual({ name: '지은' });
    expect(normalizeProfile({ name: 3 })).toEqual({ name: '' });
    expect(normalizeProfile(['x'])).toEqual({ name: '' });
    expect(normalizeProfile(null)).toEqual({ name: '' });
  });

  it('a name change goes through the shared store: kept fields, one write the uploads can see', async () => {
    window.localStorage.setItem(KEYS.profile, JSON.stringify({ name: '', extra: 1 }));
    const { setProfileName, readProfile } = await import('@/lib/profile');
    const { keyGeneration } = await import('@/lib/dirty');
    const { subscribeToKey } = await import('@/lib/store-factory');
    const seen = vi.fn();
    subscribeToKey(KEYS.profile, seen);

    setProfileName('지은');
    expect(JSON.parse(window.localStorage.getItem(KEYS.profile) ?? 'null')).toEqual({
      name: '지은',
      extra: 1,
    });
    expect(readProfile().name).toBe('지은');
    // Screens subscribed to the key re-render; the server backup and the mirror see a write.
    expect(seen).toHaveBeenCalledTimes(1);
    expect(keyGeneration(KEYS.profile)).toBeGreaterThan(0);
  });
});
