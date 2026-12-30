/** Small bounded per-document cache shared by the sidebar tree providers. */
export const SIDEBAR_CACHE_LIMIT = 8;

export function cacheGet<K, V>(map: Map<K, V>, key: K): V | undefined {
  const value = map.get(key);
  if (value === undefined) return undefined;
  // Touch on hit so frequently visited documents stay in the bounded cache.
  map.delete(key);
  map.set(key, value);
  return value;
}

export function cacheSet<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > SIDEBAR_CACHE_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}
