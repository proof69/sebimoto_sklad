import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../auth/AuthProvider';

const storageKey = (userId: string) => `expedice-pinned-orders:${userId}`;

function readPins(userId: string): string[] {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  } catch {
    return [];
  }
}

function writePins(userId: string, ids: string[]) {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(ids));
  } catch {
    /* Úložiště může být zakázané. */
  }
}

/** Připnutí zakázek je osobní stav (jako motiv), ukládá se do localStorage podle uživatele. */
export function usePinnedOrders() {
  const { profile } = useAuth();
  const userId = profile?.id ?? null;
  const [pinnedIds, setPinnedIds] = useState<string[]>(() => (userId ? readPins(userId) : []));

  useEffect(() => {
    setPinnedIds(userId ? readPins(userId) : []);
  }, [userId]);

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  const togglePin = useCallback((orderId: string) => {
    if (!userId) return;
    setPinnedIds(current => {
      const next = current.includes(orderId) ? current.filter(id => id !== orderId) : [...current, orderId];
      writePins(userId, next);
      return next;
    });
  }, [userId]);

  const isPinned = useCallback((orderId: string) => pinnedSet.has(orderId), [pinnedSet]);

  return { pinnedIds, pinnedSet, togglePin, isPinned };
}
