import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { s3Status } from '../../test/fixtures';
import S3Backups from '../backup/S3Backups';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: toast }));
const saveBlob = vi.hoisted(() => vi.fn());
vi.mock('../../utils/saveBlob', () => ({ saveBlob }));
const api = vi.hoisted(() => ({
  getS3Status: vi.fn(),
  createS3Certificate: vi.fn(),
  getS3Files: vi.fn(),
  getS3Template: vi.fn(),
  saveS3Config: vi.fn(),
  startS3Copy: vi.fn(),
  updateS3Settings: vi.fn(),
  disconnectS3: vi.fn(),
}));
vi.mock('../../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../services/api')>()), ...api }));

const outputs = {
  bucket: 'nuggets-backups-backupbucket-abc123',
  trustAnchorArn: 'arn:aws:rolesanywhere:us-east-1:123456789012:trust-anchor/11111111-2222-3333-4444-555555555555',
  profileArn: 'arn:aws:rolesanywhere:us-east-1:123456789012:profile/11111111-2222-3333-4444-555555555555',
  roleArn: 'arn:aws:iam::123456789012:role/nuggets-backups',
};
const certificate = { expiresAt: '2099-01-01T12:00:00.000Z' };
const connected = { certificate, connection: { bucket: outputs.bucket, folder: 'nuggets/' } };
const show = (status: Parameters<typeof s3Status>[0]) => {
  api.getS3Status.mockResolvedValue(s3Status(status));
  renderWithProviders(<Theme><S3Backups /></Theme>);
};

describe('S3Backups', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getS3Template.mockResolvedValue({ success: true, fileName: 'nuggets-backups-s3.yaml', template: 'Resources: {}' });
  });

  it('makes a certificate with the first template, and asks for the outputs after it', async () => {
    show({});
    const download = await screen.findByRole('button', { name: 'Download the template' });
    expect(screen.queryByLabelText('BucketName')).not.toBeInTheDocument();
    api.getS3Status.mockResolvedValue(s3Status({ certificate }));
    await userEvent.click(download);
    expect(await screen.findByLabelText('BucketName')).toBeInTheDocument();
    // Asked for only if there is none: another tab may have made one, which the stack trusts.
    expect(api.createS3Certificate.mock.calls).toEqual([[false]]);
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'nuggets-backups-s3.yaml');
    // Again: the same certificate, which the stack may have already.
    await userEvent.click(screen.getByRole('button', { name: 'Download the template again' }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(2));
    expect(api.createS3Certificate.mock.calls).toEqual([[false], [false]]);
  });

  it('checks the outputs before sending them, and says why AWS refused', async () => {
    show({ certificate });
    await userEvent.type(await screen.findByLabelText('BucketName'), outputs.bucket);
    await userEvent.type(screen.getByLabelText('TrustAnchorArn'), outputs.trustAnchorArn);
    await userEvent.type(screen.getByLabelText('ProfileArn'), outputs.trustAnchorArn);
    await userEvent.type(screen.getByLabelText('RoleArn'), outputs.roleArn);
    await userEvent.click(screen.getByRole('button', { name: 'Connect to S3' }));
    expect(await screen.findByText("Paste the profile ARN from the stack's outputs")).toBeInTheDocument();
    expect(api.saveS3Config).not.toHaveBeenCalled();

    await userEvent.clear(screen.getByLabelText('ProfileArn'));
    await userEvent.type(screen.getByLabelText('ProfileArn'), outputs.profileArn);
    api.saveS3Config.mockRejectedValueOnce(Object.assign(new Error('There is no S3 bucket with that name.'), { status: 422 }));
    await userEvent.click(screen.getByRole('button', { name: 'Connect to S3' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('There is no S3 bucket with that name.', expect.anything()));
    expect(api.saveS3Config).toHaveBeenCalledWith(outputs);
    expect(screen.getByLabelText('BucketName')).toHaveValue(outputs.bucket);
  });

  it('says how the last copy went, and copies again', async () => {
    show({ ...connected, lastCopy: { finishedAt: '2026-01-10T12:00:00.000Z', copied: 3, failed: 2, problem: "The role isn't allowed to." } });
    expect(await screen.findByText('Last copy failed')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent("2 backups not copiedThe role isn't allowed to. The next copy tries again.");
    api.getS3Status.mockResolvedValue(s3Status({ ...connected, copying: true }));
    await userEvent.click(screen.getByRole('button', { name: 'Copy now' }));
    expect(api.startS3Copy).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: 'Copying…' })).toBeDisabled();
  });

  it('leads to the guide in Help, and says what connecting does', async () => {
    show({ certificate });
    expect(await screen.findByRole('link', { name: 'Step-by-step guide' })).toHaveAttribute('href', '/help#s3-backups');
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    expect(screen.getByText('What happens when you connect')).toBeInTheDocument();
  });

  it('tests the connection', async () => {
    show(connected);
    api.getS3Files.mockResolvedValue([{ fileName: 'a.tar.age', size: 1 }, { fileName: 'b.tar.age', size: 1 }]);
    await userEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('S3 connection works: 2 backups in the bucket'));
    api.getS3Files.mockRejectedValue(Object.assign(new Error('There is no S3 bucket with that name.'), { status: 422 }));
    await userEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('There is no S3 bucket with that name.'));
  });

  it('warns before the certificate ends', async () => {
    show({ ...connected, certificate: { expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() } });
    expect(await screen.findByText('The certificate ends soon')).toBeInTheDocument();
  });

  it('says the certificate has ended, not that it is connected', async () => {
    show({ ...connected, certificate: { expiresAt: '2026-01-02T12:00:00.000Z' } });
    expect(await screen.findByText('Certificate ended')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The certificate has ended');
    expect(screen.queryByText('The certificate ends soon')).not.toBeInTheDocument();
  });

  it('makes a new certificate only once confirmed, and downloads its template', async () => {
    show(connected);
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(screen.queryByText('The certificate ends soon')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'New certificate…' }));
    expect(api.createS3Certificate).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: 'Make a new certificate' }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1));
    expect(api.createS3Certificate.mock.calls).toEqual([[true]]);
  });

  it('says a new certificate was made when only its template failed, which can be downloaded again', async () => {
    show(connected);
    api.getS3Template.mockRejectedValueOnce(new Error('Failed to fetch'));
    await userEvent.click(await screen.findByRole('button', { name: 'New certificate…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Make a new certificate' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^The new certificate was made, but/)));
    await userEvent.click(screen.getByRole('button', { name: 'Download the template' }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1));
    expect(api.createS3Certificate.mock.calls).toEqual([[true], [false]]);
  });

  it('turns automatic copies off, and disconnects once confirmed', async () => {
    show(connected);
    await userEvent.click(await screen.findByRole('switch', { name: /^Copy new backups automatically/ }));
    await waitFor(() => expect(api.updateS3Settings).toHaveBeenCalledWith(false));
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(api.disconnectS3).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(api.disconnectS3).toHaveBeenCalledTimes(1));
  });
});
