import { expect, type Page } from '@playwright/test';
import { setupToken } from './deployment';

/**
 * Steps in the app that the journeys and the README's screenshots both take, through its pages.
 * Every name here is made up.
 */

/** The deployment's first administrator, who the first-run setup creates. */
export const ADMIN = {
  firstName: 'Avery',
  lastName: 'Example',
  email: 'avery@example.com',
  password: 'correct horse battery staple',
};

/** First-run setup on the page the app opens on, with a new setup token: it signs the admin in. */
export async function firstRunSetup(page: Page, person: typeof ADMIN = ADMIN): Promise<void> {
  await page.getByLabel('Setup token').fill(setupToken());
  await page.getByLabel('First name').fill(person.firstName);
  await page.getByLabel('Last name').fill(person.lastName);
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(person.email);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(person.password);
  await page.getByRole('textbox', { name: 'Confirm password', exact: true }).fill(person.password);
  await page.getByRole('button', { name: 'Create administrator' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

/** A new ledger in the organization's settings, then switched to. */
export async function createLedger(page: Page, name: string): Promise<void> {
  await page.goto('/settings/organization');
  await page.getByRole('region', { name: 'New ledger' }).getByRole('button', { name: 'Create ledger' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create ledger' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: 'Create ledger' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`) })).toBeVisible();

  await page.getByRole('button', { name: /^Switch ledger/ }).click();
  await page.getByRole('menuitemradio', { name }).click();
  await expect(page.getByRole('button', { name: `Switch ledger (current: ${name})` })).toBeVisible();
}
