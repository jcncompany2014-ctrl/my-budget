'use client';

import { KEYS } from '@/lib/storage-keys';
import { createValueStore, readStorageValue, writeStorageValue } from '@/lib/store-factory';

export type Profile = {
  name: string;
};

const DEFAULT: Profile = { name: '' };

/** A stored profile over the default — a missing or malformed name reads as ''. */
export function normalizeProfile(data: unknown): Profile {
  const o = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const name = (o as { name?: unknown }).name;
  return { ...o, name: typeof name === 'string' ? name : '' };
}

/**
 * Read synchronously from the shared store: a screen has the name on its first
 * client render (no empty-then-filled second render), a change made on one
 * screen reaches the others, and the write is seen by the background uploads.
 */
const useProfileStore = createValueStore<Profile>(KEYS.profile, DEFAULT, {
  validate: normalizeProfile,
});

/** Current profile for non-React callers. */
export function readProfile(): Profile {
  return normalizeProfile(readStorageValue<unknown>(KEYS.profile, null));
}

/** Over what is stored now — other fields are kept. */
export function setProfileName(name: string) {
  writeStorageValue<Profile>(KEYS.profile, { ...readProfile(), name });
}

export function useProfile() {
  const { value: profile, ready } = useProfileStore();
  return { profile, ready, setName: setProfileName };
}
