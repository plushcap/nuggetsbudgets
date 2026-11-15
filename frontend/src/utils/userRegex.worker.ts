/**
 * Runs one typed pattern against one text, off the page's thread (userRegex.ts starts this and
 * ends it when a pattern takes too long). It answers `null` for a pattern that doesn't compile.
 */
interface RegexRequest {
  pattern: string;
  text: string;
}

self.onmessage = (event: MessageEvent<RegexRequest>) => {
  const { pattern, text } = event.data;
  let matches: boolean | null;
  try {
    matches = new RegExp(pattern, 'i').test(text);
  } catch {
    matches = null;
  }
  self.postMessage({ matches });
};

// Loaded: the page starts timing a pattern only from here.
self.postMessage({ ready: true });
