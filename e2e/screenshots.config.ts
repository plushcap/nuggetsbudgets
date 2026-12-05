import { defineConfig } from '@playwright/test';
import journeys from './playwright.config';

/**
 * The README's screenshots (screenshots/readme.spec.ts), against the deployment the journeys run
 * on: e2e/run.sh --config screenshots.config.ts. They write docs/screenshots/*.png.
 */
export default defineConfig({ ...journeys, testDir: './screenshots' });
