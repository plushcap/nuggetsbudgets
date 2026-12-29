import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const api = vi.hoisted(() => ({
  getPushPublicKey: vi.fn(),
  savePushSubscription: vi.fn(),
  removePushSubscription: vi.fn(),
}));
vi.mock('../../services/api', () => api);

import { disablePush, disablePushOnSignOut, enablePush, getPushState, syncPushSubscription } from '../pushNotifications';

// Server key as base64url, and the bytes the browser holds for it.
const SERVER_KEY = 'BAECAwQ';
const SERVER_KEY_BYTES = new Uint8Array([4, 1, 2, 3, 4]);

function fakeSubscription(keyBytes: Uint8Array) {
  return {
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    options: { applicationServerKey: keyBytes.buffer },
    toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: vi.fn().mockResolvedValue(true),
  };
}

function installBrowser({
  permission = 'default' as NotificationPermission,
  requestResult = 'granted' as NotificationPermission,
  registration = true,
  existing = null as ReturnType<typeof fakeSubscription> | null,
  userAgent = 'Mozilla/5.0 (Linux; Android 16; Pixel 11)',
} = {}) {
  const pushManager = {
    getSubscription: vi.fn().mockResolvedValue(existing),
    subscribe: vi.fn().mockResolvedValue(fakeSubscription(SERVER_KEY_BYTES)),
  };
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PushManager', function PushManager() {});
  vi.stubGlobal('Notification', { permission, requestPermission: vi.fn().mockResolvedValue(requestResult) });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
  Object.defineProperty(navigator, 'serviceWorker', {
    value: { getRegistration: vi.fn().mockResolvedValue(registration ? { pushManager } : undefined) },
    configurable: true,
  });
  return { pushManager };
}

describe('pushNotifications', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.savePushSubscription.mockResolvedValue({ uuid: 'sub' });
    api.getPushPublicKey.mockResolvedValue({ publicKey: SERVER_KEY });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports insecure over plain http', async () => {
    installBrowser();
    vi.stubGlobal('isSecureContext', false);
    expect(await getPushState()).toBe('insecure');
  });

  it('asks iPhone Safari tabs to install to the Home Screen first', async () => {
    installBrowser({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari' });
    expect(await getPushState()).toBe('install-first');
  });

  it('reports denied when the site is blocked', async () => {
    installBrowser({ permission: 'denied' });
    expect(await getPushState()).toBe('denied');
  });

  it('reports enabled only with permission and a subscription', async () => {
    installBrowser({ permission: 'granted', existing: fakeSubscription(SERVER_KEY_BYTES) });
    expect(await getPushState()).toBe('enabled');
  });

  it('subscribes with the server key and registers the subscription', async () => {
    const { pushManager } = installBrowser();
    expect(await enablePush('u-alice')).toBe('enabled');
    expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: SERVER_KEY_BYTES });
    expect(api.savePushSubscription).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc' }));
  });

  it('replaces a subscription made for a different server key', async () => {
    const stale = fakeSubscription(new Uint8Array([4, 9, 9, 9, 9]));
    const { pushManager } = installBrowser({ existing: stale });
    await enablePush('u-alice');
    expect(stale.unsubscribe).toHaveBeenCalled();
    expect(pushManager.subscribe).toHaveBeenCalled();
  });

  it('reuses a subscription already made for the server key', async () => {
    const { pushManager } = installBrowser({ existing: fakeSubscription(SERVER_KEY_BYTES) });
    await enablePush('u-alice');
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(api.savePushSubscription).toHaveBeenCalled();
  });

  it('stops when the person declines', async () => {
    const { pushManager } = installBrowser({ requestResult: 'denied' });
    expect(await enablePush('u-alice')).toBe('denied');
    expect(pushManager.subscribe).not.toHaveBeenCalled();
  });

  it('signs out without waiting on a service worker that never registered', async () => {
    installBrowser({ registration: false });
    await expect(disablePushOnSignOut()).resolves.toBeUndefined();
    expect(api.removePushSubscription).not.toHaveBeenCalled();
  });

  it('forgets this device on sign-out', async () => {
    const existing = fakeSubscription(SERVER_KEY_BYTES);
    installBrowser({ permission: 'granted', existing });
    await disablePushOnSignOut();
    expect(api.removePushSubscription).toHaveBeenCalledWith(existing.endpoint);
    expect(existing.unsubscribe).toHaveBeenCalled();
  });

  it('reads as off after the server refused the new subscription', async () => {
    const made = fakeSubscription(SERVER_KEY_BYTES);
    const { pushManager } = installBrowser();
    pushManager.subscribe.mockResolvedValue(made);
    api.savePushSubscription.mockRejectedValue(new Error('refused'));
    await expect(enablePush('u-alice')).rejects.toThrow('refused');
    expect(made.unsubscribe).toHaveBeenCalled();
  });

  it('keeps an existing subscription when re-saving it fails', async () => {
    const existing = fakeSubscription(SERVER_KEY_BYTES);
    installBrowser({ permission: 'granted', existing });
    api.savePushSubscription.mockRejectedValue(new Error('offline'));
    await syncPushSubscription('u-alice');
    expect(existing.unsubscribe).not.toHaveBeenCalled();
  });

  it('subscribes again at sign-in when the server key has changed', async () => {
    const stale = fakeSubscription(new Uint8Array([4, 9, 9, 9, 9]));
    const { pushManager } = installBrowser({ permission: 'granted', existing: stale });
    await syncPushSubscription('u-alice');
    expect(stale.unsubscribe).toHaveBeenCalled();
    expect(pushManager.subscribe).toHaveBeenCalled();
    expect(api.savePushSubscription).toHaveBeenCalled();
  });

  it('comes back after the browser dropped the subscription', async () => {
    installBrowser({ permission: 'granted', existing: fakeSubscription(SERVER_KEY_BYTES) });
    await syncPushSubscription('u-alice');
    const { pushManager } = installBrowser({ permission: 'granted' });
    await syncPushSubscription('u-alice');
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
  });

  describe('signing in again after signing out', () => {
    const signOut = async () => {
      installBrowser({ permission: 'granted', existing: fakeSubscription(SERVER_KEY_BYTES) });
      await syncPushSubscription('u-alice');
      await disablePushOnSignOut();
      api.savePushSubscription.mockClear();
    };

    it('turns push back on for the same person', async () => {
      await signOut();
      const { pushManager } = installBrowser({ permission: 'granted' });
      await syncPushSubscription('u-alice');
      expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
      expect(api.savePushSubscription).toHaveBeenCalledTimes(1);
    });

    it('leaves it off for someone else', async () => {
      await signOut();
      const { pushManager } = installBrowser({ permission: 'granted' });
      await syncPushSubscription('u-bob');
      expect(pushManager.subscribe).not.toHaveBeenCalled();
    });

    it('leaves it off once the browser no longer allows it', async () => {
      await signOut();
      const { pushManager } = installBrowser({ permission: 'default' });
      await syncPushSubscription('u-alice');
      expect(pushManager.subscribe).not.toHaveBeenCalled();
    });

    it('leaves it off for a person who had turned it off', async () => {
      installBrowser({ permission: 'granted', existing: fakeSubscription(SERVER_KEY_BYTES) });
      await disablePush('u-alice');
      const { pushManager } = installBrowser({ permission: 'granted' });
      await disablePushOnSignOut();
      await syncPushSubscription('u-alice');
      expect(pushManager.subscribe).not.toHaveBeenCalled();
    });
  });

  it('ends a subscription someone else left, and keeps it theirs', async () => {
    installBrowser({ permission: 'granted', existing: fakeSubscription(SERVER_KEY_BYTES) });
    await syncPushSubscription('u-alice');
    api.savePushSubscription.mockClear();

    const left = fakeSubscription(SERVER_KEY_BYTES);
    installBrowser({ permission: 'granted', existing: left });
    await syncPushSubscription('u-bob');
    expect(left.unsubscribe).toHaveBeenCalled();
    expect(api.savePushSubscription).not.toHaveBeenCalled();

    const { pushManager } = installBrowser({ permission: 'granted' });
    await syncPushSubscription('u-alice');
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
  });

  it('keeps one person’s choice when another turns push on and off', async () => {
    installBrowser();
    await enablePush('u-alice');
    await enablePush('u-bob');
    installBrowser({ permission: 'granted', existing: fakeSubscription(SERVER_KEY_BYTES) });
    await disablePush('u-bob');

    const { pushManager } = installBrowser({ permission: 'granted' });
    await syncPushSubscription('u-bob');
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    await syncPushSubscription('u-alice');
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
  });

  it('tries again at the next sign-in after replacing an old subscription failed', async () => {
    const { pushManager } = installBrowser({ permission: 'granted', existing: fakeSubscription(new Uint8Array([4, 9, 9, 9, 9])) });
    pushManager.subscribe.mockRejectedValue(new Error('offline'));
    await syncPushSubscription('u-alice');

    const next = installBrowser({ permission: 'granted' });
    await syncPushSubscription('u-alice');
    expect(next.pushManager.subscribe).toHaveBeenCalledTimes(1);
  });

  it('leaves nothing subscribed when signing out overtakes the sync', async () => {
    installBrowser();
    await enablePush('u-alice');
    api.savePushSubscription.mockClear();

    const { pushManager } = installBrowser({ permission: 'granted' });
    const made = fakeSubscription(SERVER_KEY_BYTES);
    let finish: (subscription: typeof made) => void = () => {};
    pushManager.subscribe.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const syncing = syncPushSubscription('u-alice');
    await vi.waitFor(() => expect(pushManager.subscribe).toHaveBeenCalled());
    await disablePushOnSignOut();
    finish(made);
    await syncing;
    expect(made.unsubscribe).toHaveBeenCalled();
    expect(api.savePushSubscription).not.toHaveBeenCalled();
  });

  it('stays off when signing out or turning it off comes as the sync starts', async () => {
    for (const turnOff of [() => disablePushOnSignOut(), () => disablePush('u-alice')]) {
      installBrowser();
      await enablePush('u-alice');
      api.savePushSubscription.mockClear();

      const { pushManager } = installBrowser({ permission: 'granted' });
      const syncing = syncPushSubscription('u-alice');
      await turnOff();
      await syncing;
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      expect(api.savePushSubscription).not.toHaveBeenCalled();
    }
  });

  it('does not take signing out over a subscription someone else left as wanting push', async () => {
    installBrowser({ permission: 'granted', existing: fakeSubscription(SERVER_KEY_BYTES) });
    await syncPushSubscription('u-alice');
    const syncing = syncPushSubscription('u-bob');
    await disablePushOnSignOut();
    await syncing;

    const { pushManager } = installBrowser({ permission: 'granted' });
    await syncPushSubscription('u-bob');
    expect(pushManager.subscribe).not.toHaveBeenCalled();
  });
});
