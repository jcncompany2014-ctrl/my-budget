'use client';

import { KEYS } from '@/lib/storage-keys';
import { createListStore } from '@/lib/store-factory';
import type { Challenge } from '@/lib/types';

/**
 * 챌린지 no longer has a screen (/settings/challenges redirects to settings):
 * the monthly budgets do its job. The store stays so saved challenges keep
 * travelling with backups and the cloud mirror.
 */
export const useChallenges = createListStore<Challenge>(KEYS.challenges);
