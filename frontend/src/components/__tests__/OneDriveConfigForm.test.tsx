import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, apiError, type ApiRoute } from '../../test/apiServer';
import { settingsAction } from '../../test/fixtures';
import OneDriveConfigForm from '../OneDriveConfigForm';

/**
 * The OneDrive app registration: the client id and redirect address are shown and saved; the
 * secret is never shown, is asked for the first time, and is sent only when one is typed.
 */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

const CONFIG = { success: true, clientId: 'client-1', redirectUri: 'https://nuggets.example.com/api/onedrive/callback', clientSecretSet: true };

const renderForm = (routes: Record<string, ApiRoute> = {}, onSaved = vi.fn()) => {
  const api = mockApi({ 'GET /onedrive/config': CONFIG, 'PUT /onedrive/config': settingsAction(), ...routes });
  renderWithProviders(<Theme><OneDriveConfigForm onSaved={onSaved} /></Theme>);
  return { api, onSaved };
};

const loaded = async () => {
  const save = await screen.findByRole('button', { name: 'Save OneDrive settings' });
  await waitFor(() => expect(save).toBeEnabled());
  return save;
};

describe('OneDriveConfigForm', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it('saves a changed client id without touching the stored secret', async () => {
    const { api, onSaved } = renderForm();
    const save = await loaded();
    const clientId = screen.getByLabelText('Client ID');
    expect(clientId).toHaveValue('client-1');
    expect(screen.getByLabelText('Client secret')).toHaveValue('');
    await userEvent.clear(clientId);
    await userEvent.type(clientId, ' client-2 ');
    await userEvent.click(save);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('OneDrive settings saved'));
    expect(api.calls('PUT /onedrive/config')).toHaveLength(1);
    expect(api.calls('PUT /onedrive/config')[0].body).toEqual({ clientId: 'client-2', redirectUri: CONFIG.redirectUri });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('sends a new secret when one is typed, then empties the field', async () => {
    const { api } = renderForm();
    const save = await loaded();
    const secret = screen.getByLabelText('Client secret');
    await userEvent.type(secret, 'a-new-value');
    await userEvent.click(save);
    await waitFor(() => expect(api.calls('PUT /onedrive/config')).toHaveLength(1));
    expect(api.calls('PUT /onedrive/config')[0].body).toEqual({ clientId: 'client-1', redirectUri: CONFIG.redirectUri, clientSecret: 'a-new-value' });
    await waitFor(() => expect(secret).toHaveValue(''));
  });

  it('asks for the secret while none is stored, and for the client id, before sending anything', async () => {
    const { api, onSaved } = renderForm({ 'GET /onedrive/config': { ...CONFIG, clientId: '', clientSecretSet: false } });
    const save = await loaded();
    await userEvent.click(save);
    expect(toast.error).toHaveBeenCalledWith('Client ID and Redirect URI are required');
    await userEvent.type(screen.getByLabelText('Client ID'), 'client-1');
    await userEvent.click(save);
    expect(toast.error).toHaveBeenCalledWith('Client Secret is required');
    expect(api.calls('PUT /onedrive/config')).toHaveLength(0);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("says so when the save fails, and doesn't tell the page it saved", async () => {
    const { onSaved } = renderForm({ 'PUT /onedrive/config': apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    await userEvent.click(await loaded());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to save OneDrive settings'));
    expect(toast.success).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });
});
