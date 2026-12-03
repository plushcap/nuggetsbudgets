/**
 * API Settings Module - System Settings Operations
 *
 * Handles all settings-related API operations:
 * - General system settings
 * - Timezone configuration
 *
 * Each answer is parsed with its `@nuggets/shared` schema.
 */

import { generalSettingsResponseSchema, settingsActionResponseSchema, timeZoneOptionsResponseSchema } from '@nuggets/shared';
import { apiGet, apiPost, toLedgerWording } from './base';
import { parseAnswer } from './parseAnswer';
import type { SystemSetting, TimezoneOption } from './types';

/**
 * Get all general settings. Their descriptions come from the server, which calls a ledger a
 * tenant, so they are shown in Ledger wording, as its errors are.
 */
export const getGeneralSettings = async (): Promise<SystemSetting[]> => {
  const result = parseAnswer(generalSettingsResponseSchema, await apiGet<unknown>('/settings/general'), 'general settings');
  // `?? ''`: a production build reads a mismatched answer as it came (parseAnswer), maybe without one.
  return result.map((setting) => ({ ...setting, description: toLedgerWording(setting.description ?? '') }));
};

/**
 * Update general settings
 */
export const updateGeneralSettings = async (settings: Record<string, string>): Promise<void> => {
  parseAnswer(settingsActionResponseSchema, await apiPost<unknown>('/settings/general', { settings }), 'general settings saved');
};

/**
 * Get list of available timezones
 */
export const getAvailableTimezones = async (): Promise<TimezoneOption[]> =>
  parseAnswer(timeZoneOptionsResponseSchema, await apiGet<unknown>('/settings/timezones'), 'time zones');
