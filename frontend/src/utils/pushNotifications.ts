import { getPushPublicKey, removePushSubscription, savePushSubscription } from '../services/api';
import { logger } from './logger';
import { readStoredJson, writeStoredJson } from './storage';

/**
 * The people (user uuids) who want push in this browser: they turned it on here and haven't
 * turned it off. Signing in turns it back on for them, and for nobody else, when signing out
 * or the browser dropped the subscription.
 */
const WANTED_BY = 'push-wanted-by';

function wantedBy(): string[] {
  const stored = readStoredJson<unknown>('local', WANTED_BY, []);
  return Array.isArray(stored) ? stored.filter((uuid) => typeof uuid === 'string') : [];
}

function setWanted(userUuid: string, wanted: boolean): void {
  const others = wantedBy().filter((uuid) => uuid !== userUuid);
  writeStoredJson('local', WANTED_BY, wanted ? [...others, userUuid] : others);
}

/** How often push was turned off here, so a subscribe under way when it is doesn't finish. */
let timesDropped = 0;

/**
 * What this browser can do about Nuggets push notifications:
 * - `unsupported`  no Push API at all (old browser)
 * - `insecure`     the page isn't on HTTPS, so browsers withhold service workers and push
 * - `install-first` iPhone/iPad Safari: push only exists in the app added to the Home Screen
 * - `denied`       the person blocked notifications for the site in browser settings
 * - `enabled` / `disabled`  whether this browser is subscribed
 */
export type PushState = 'unsupported' | 'insecure' | 'install-first' | 'denied' | 'enabled' | 'disabled';

function isIosBrowserTab(): boolean {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
    // iPadOS reports itself as a Mac; touch support gives it away.
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return ios && !standalone;
}

function base64UrlToBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64Url + '='.repeat((4 - (base64Url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) return false;
  const view = new Uint8Array(a);
  return view.every((byte, i) => byte === b[i]);
}

// getRegistration, not serviceWorker.ready: `ready` never settles if the worker
// failed to register, which would hang sign-out.
async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return registration ? registration.pushManager.getSubscription() : null;
}

export async function getPushState(): Promise<PushState> {
  if (!window.isSecureContext) return 'insecure';
  if (isIosBrowserTab()) return 'install-first';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission !== 'granted') return 'disabled';
  return (await currentSubscription()) ? 'enabled' : 'disabled';
}

/**
 * Ask for permission (must run from a click: browsers ignore the prompt
 * otherwise), subscribe this browser, and register it with the server for `userUuid`.
 * Returns the resulting state, e.g. `denied` if the person said no.
 */
export async function enablePush(userUuid: string): Promise<PushState> {
  const droppedBefore = timesDropped;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'disabled';

  await subscribeThisBrowser(droppedBefore);
  setWanted(userUuid, true);
  return 'enabled';
}

/**
 * Subscribe this browser with the server's key, unless it is already, and save that on the
 * server. `droppedBefore` is `timesDropped` as the caller started, before it waited on
 * anything: push turned off since then stays off.
 */
async function subscribeThisBrowser(droppedBefore: number): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) throw new Error('The Nuggets service worker is not registered');
  const { publicKey } = await getPushPublicKey();
  const applicationServerKey = base64UrlToBytes(publicKey);

  let subscription = await registration.pushManager.getSubscription();
  // A subscription made for a different server key can't receive our pushes.
  if (subscription && !sameKey(subscription.options.applicationServerKey, applicationServerKey)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  const existing = subscription;
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });

  try {
    if (timesDropped !== droppedBefore) throw new Error('Push was turned off while it was being turned on');
    await savePushSubscription(subscription.toJSON());
  } catch (err) {
    // The server doesn't have it, so nothing would come: left in place, the browser would
    // report push as on.
    if (!existing) await subscription.unsubscribe();
    throw err;
  }
}

/** Unsubscribe this browser and forget it on the server. */
async function dropSubscription(): Promise<void> {
  timesDropped++;
  const subscription = await currentSubscription();
  if (!subscription) return;
  await removePushSubscription(subscription.endpoint);
  await subscription.unsubscribe();
}

/** Turn push off in this browser for `userUuid`, until they turn it on again. */
export async function disablePush(userUuid: string): Promise<void> {
  await dropSubscription();
  setWanted(userUuid, false);
}

/**
 * Bring this browser's push up to date when `userUuid` signs in. Push services rotate
 * endpoints, the server prunes ones that stop working and its key can change, so the app
 * reports what the browser actually holds, and subscribes again for someone who had push on
 * here and didn't turn it off. A subscription left by someone else (their session expired) is
 * ended, not handed over.
 */
export async function syncPushSubscription(userUuid: string): Promise<void> {
  const droppedBefore = timesDropped;
  try {
    const state = await getPushState();
    if (timesDropped !== droppedBefore) return;
    const people = wantedBy();
    const wanted = people.includes(userUuid);
    if (state === 'enabled' && !wanted && people.length > 0) {
      await (await currentSubscription())?.unsubscribe();
      return;
    }
    if (state !== 'enabled' && !(state === 'disabled' && wanted && Notification.permission === 'granted')) return;
    // First: a failure below leaves push off, and the next sign-in tries again. Also records
    // someone who turned push on before this list was kept.
    setWanted(userUuid, true);
    await subscribeThisBrowser(droppedBefore);
  } catch (err) {
    logger.warn({ err }, 'Could not sync the push subscription');
  }
}

/**
 * Best-effort unsubscribe for sign-out, so the next person on this device doesn't get these
 * alerts. Whoever wanted push here still does: {@link syncPushSubscription} turns it back on.
 */
export async function disablePushOnSignOut(): Promise<void> {
  try {
    if ('serviceWorker' in navigator && 'PushManager' in window) await dropSubscription();
  } catch (err) {
    logger.warn({ err }, 'Could not remove the push subscription on sign-out');
  }
}
