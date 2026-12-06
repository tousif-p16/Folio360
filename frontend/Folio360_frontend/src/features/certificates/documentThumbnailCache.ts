const MAX_CACHE_ENTRIES = 60;

export const renderedThumbnailCache = new Map<string, string>();
export const inFlightRenders = new Map<string, Promise<string>>();

export function clearDocumentThumbnailCache(): void {
  for (const cachedUrl of renderedThumbnailCache.values()) {
    if (cachedUrl.startsWith('blob:')) {
      URL.revokeObjectURL(cachedUrl);
    }
  }
  renderedThumbnailCache.clear();
  inFlightRenders.clear();
}

export function setCachedThumbnail(key: string, dataUrlOrBlobUrl: string): void {
  if (renderedThumbnailCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = renderedThumbnailCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestValue = renderedThumbnailCache.get(oldestKey);
      if (oldestValue?.startsWith('blob:')) {
        URL.revokeObjectURL(oldestValue);
      }
      renderedThumbnailCache.delete(oldestKey);
    }
  }
  renderedThumbnailCache.set(key, dataUrlOrBlobUrl);
}
