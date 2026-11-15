import { todayLocal } from '../utils/dateUtils';
import { DEFAULT_TIMEZONE } from '../utils/timezone';
import { useGeneralSettingsQuery } from './queries';

/** Today in the IANA zone `timeZone`, as 'YYYY-MM-DD'; the browser's day for a zone Intl doesn't know. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}`;
  } catch {
    return todayLocal();
  }
}

/**
 * The household's today: the day in its application_timezone, as the server's
 * app_today() reads it (UTC until it sets one), not the browser's, which is a day off near
 * midnight for a member travelling or abroad. The browser's day while the setting loads
 * (`known` false) and when it didn't load. The one place a page gets it from when no answer
 * of its own carries the server's day.
 */
export function useHouseholdToday(options?: Parameters<typeof useGeneralSettingsQuery>[0]): { today: string; known: boolean } {
  const { data: settings, isPending } = useGeneralSettingsQuery(options);
  if (!settings) return { today: todayLocal(), known: !isPending };
  const zone = settings.find((s) => s.setting_key === 'application_timezone')?.setting_value || DEFAULT_TIMEZONE;
  return { today: todayIn(zone), known: true };
}
