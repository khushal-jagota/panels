import { useSyncExternalStore } from 'react';
import { COMPACT_LAYOUT_MEDIA_QUERY } from '../compactLayout';

const phone = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(COMPACT_LAYOUT_MEDIA_QUERY) : null;

export function usePhoneLayout(): boolean {
  return useSyncExternalStore(
    change => { const media = phone(); media?.addEventListener('change', change); return () => media?.removeEventListener('change', change); },
    () => phone()?.matches ?? false,
    () => false,
  );
}
