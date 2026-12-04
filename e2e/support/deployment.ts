import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * The run's deployment, outside the browser: its database and the backend's own commands. Read by
 * the journeys and the README's screenshots, which e2e/run.sh starts.
 */

/** The run's database, as its owner (e2e/run.sh sets it). */
export function databaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) throw new Error('E2E_DATABASE_URL is not set: run the tests through e2e/run.sh');
  return url;
}

/**
 * Set the deployment's time zone (application_timezone, which a ledger that sets none takes), as
 * the deployment-settings page would. The backend reads it per request.
 */
export function setHouseholdZone(name: string): void {
  execFileSync('psql', [databaseUrl(), '-XAq', '-v', 'ON_ERROR_STOP=1', '-v', `zone=${name}`], {
    input:
      "INSERT INTO system_settings (setting_key, setting_value, category) VALUES ('application_timezone', :'zone', 'general')\n" +
      '  ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;\n',
    encoding: 'utf8',
  });
}

/** The household's time zone and day as the backend has them (app_timezone() and app_today()). */
export function householdDay(): { zone: string; day: string } {
  const [zone = '', day = ''] = execFileSync('psql', [databaseUrl(), '-XAtc', 'SELECT app_timezone(), app_today()'], { encoding: 'utf8' })
    .trim()
    .split('|');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`app_today() answered "${day}"`);
  return { zone, day };
}

/** A new one-time setup token, from the backend's own command (backend/dist/scripts). */
export function setupToken(): string {
  const out = execFileSync('node', ['dist/scripts/setup-token.js'], {
    cwd: path.resolve(import.meta.dirname, '../../backend'),
    encoding: 'utf8',
  });
  const token = out.match(/\b[0-9a-f]{64}\b/)?.[0];
  if (!token) throw new Error(`no setup token in: ${out}`);
  return token;
}
