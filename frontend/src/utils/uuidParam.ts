import { isUuid } from '@nuggets/shared';

/** The address's `name` parameter when it is a uuid, else undefined: a filter typed by hand is no filter. */
export function uuidParam(params: URLSearchParams, name: string): string | undefined {
  const value = params.get(name);
  return isUuid(value) ? value : undefined;
}
