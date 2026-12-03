import { useEffect, useMemo, useState } from 'react';

/**
 * `value`, once it has stayed the same (by its JSON) for `delay` ms: what a request built from
 * something typed waits for. A new object with the same JSON is no change, and the answer is the
 * JSON read back, so it keeps its identity until the value really changes.
 */
export function useDebouncedValue<T>(value: T, delay: number): T {
  const text = JSON.stringify(value);
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    if (text === settled) return undefined;
    const timer = setTimeout(() => setSettled(text), delay);
    return () => clearTimeout(timer);
  }, [text, settled, delay]);
  return useMemo(() => JSON.parse(settled) as T, [settled]);
}
