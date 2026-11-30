import { isOwnImagePath } from './safeUrls';

/**
 * Resolve a stored profile-image path (`/api/images/<uuid>`) to a URL the browser can
 * load. The path is used as is, so the image loads from the app's own origin (the backend
 * only lets its own origin embed what it serves: Cross-Origin-Resource-Policy: same-origin).
 * Returns null when there's no image, or a path the app doesn't serve (an old
 * `/uploads/…` one), so callers can fall back to an initial / icon.
 */
export const profileImageUrl = (path: string | null | undefined): string | null => (isOwnImagePath(path) ? path : null);
