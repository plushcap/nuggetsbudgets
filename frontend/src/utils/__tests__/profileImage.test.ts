import { describe, it, expect } from 'vitest';
import { profileImageUrl } from '../profileImage';

describe('profileImageUrl', () => {
  it('returns null when there is no path (callers fall back to an initial/icon)', () => {
    expect(profileImageUrl(null)).toBeNull();
    expect(profileImageUrl(undefined)).toBeNull();
    expect(profileImageUrl('')).toBeNull();
  });

  it("loads a stored path from the app's own origin, in every environment", () => {
    // The backend sends Cross-Origin-Resource-Policy: same-origin, so a URL on its own
    // port (the old dev-only http://localhost:5000) would not load from the app on :3000.
    const path = '/api/images/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
    expect(profileImageUrl(path)).toBe(path);
  });

  it('shows no picture for a path the app no longer serves, or another host', () => {
    expect(profileImageUrl('/uploads/user-profiles/abc.png')).toBeNull();
    expect(profileImageUrl('//evil.example/p.png')).toBeNull();
    expect(profileImageUrl('https://evil.example/p.png')).toBeNull();
  });
});
