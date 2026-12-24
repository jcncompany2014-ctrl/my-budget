import { redirect } from 'next/navigation';

/**
 * 챌린지 is gone — monthly budgets per category (and 그 외 전부) do its job.
 * Saved challenges stay in storage and backups; an old link lands on settings.
 */
export default function ChallengesPage() {
  redirect('/settings');
}
