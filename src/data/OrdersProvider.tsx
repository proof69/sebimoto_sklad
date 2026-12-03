import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { database } from '../lib/supabase';
import { errorMessage } from '../lib/errors';
import type { Order, OrderInput, OrderPin, OrderView, Profile } from '../types';

interface OrdersState {
  views: OrderView[];
  viewsReady: boolean;
  viewsError: string | null;
  markViewed: (orderId: string) => Promise<void>;
  pins: OrderPin[];
  pinnedSet: Set<string>;
  pinsReady: boolean;
  pinsError: string | null;
  togglePin: (orderId: string) => Promise<void>;
  isPinned: (orderId: string) => boolean;
  orders: Order[];
  profiles: Map<string, Profile>;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  realtime: 'connecting' | 'live' | 'fallback';
  lastUpdated: number | null;
  reload: () => Promise<void>;
  create: (input: OrderInput) => Promise<void>;
  update: (order: Order, input: OrderInput) => Promise<void>;
  remove: (order: Order) => Promise<void>;
  ship: (order: Order) => Promise<void>;
  pack: (order: Order, productIndex: number, delta: 1 | -1, stage?: 'prepared' | 'packed') => Promise<void>;
  packingBusyOrders: Set<string>;
}
const OrdersContext = createContext<OrdersState | null>(null);

// PostgREST vrací standardně nejvýše 1 000 řádků. Stránkujeme celý seznam.
async function readAllOrders(): Promise<Order[]> {
  const rows: Order[] = [];
  let cursor: string | null = null;
  const size = 500;
  while (true) {
    let query = database().from('orders').select('*').order('id', { ascending: true }).limit(size);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query;
    if (error) throw error;
    rows.push(...data);
    if (data.length < size) return rows;
    cursor = data[data.length - 1].id;
  }
}

async function readAllProfiles(): Promise<Profile[]> {
  const rows: Profile[] = [];
  let cursor: string | null = null;
  while (true) {
    let query = database().from('profiles').select('*').order('id').limit(500);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query;
    if (error) throw error;
    rows.push(...data);
    if (data.length < 500) return rows;
    cursor = data[data.length - 1].id;
  }
}

export function OrdersProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [views, setViews] = useState<OrderView[]>([]);
  const [viewsReady, setViewsReady] = useState(false);
  const [viewsError, setViewsError] = useState<string | null>(null);
  const viewsRevision = useRef(0);
  const viewingRequests = useRef(new Set<string>());
  const [pins, setPins] = useState<OrderPin[]>([]);
  const [pinsReady, setPinsReady] = useState(false);
  const [pinsError, setPinsError] = useState<string | null>(null);
  const pinsRevision = useRef(0);
  const pinRequests = useRef(new Set<string>());
  const [profiles, setProfiles] = useState<Map<string, Profile>>(new Map());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [realtime, setRealtime] = useState<OrdersState['realtime']>('connecting');
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const revision = useRef(0);
  const alive = useRef(false);
  const packingRequests = useRef(new Set<string>());
  const [packingBusyOrders, setPackingBusyOrders] = useState<Set<string>>(new Set());

  const reloadViews = useCallback(async () => {
    const request = ++viewsRevision.current;
    try {
      const rows: OrderView[] = [];
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await database().from('order_views').select('*').order('order_id').order('user_id').range(offset, offset + 499);
        if (error) throw error;
        rows.push(...data);
        if (data.length < 500) break;
      }
      if (!alive.current || request !== viewsRevision.current) return;
      setViews(rows); setViewsReady(true); setViewsError(null);
    } catch (err) {
      if (alive.current && request === viewsRevision.current) {
        setViewsReady(false); setViewsError(errorMessage(err));
      }
    }
  }, []);

  const reloadPins = useCallback(async () => {
    const request = ++pinsRevision.current;
    try {
      const rows: OrderPin[] = [];
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await database().from('order_pins').select('*').order('order_id').range(offset, offset + 499);
        if (error) throw error;
        rows.push(...data);
        if (data.length < 500) break;
      }
      if (!alive.current || request !== pinsRevision.current) return;
      setPins(rows); setPinsReady(true); setPinsError(null);
    } catch (err) {
      if (alive.current && request === pinsRevision.current) {
        setPinsReady(false); setPinsError(errorMessage(err));
      }
    }
  }, []);

  const markViewed = useCallback(async (orderId: string) => {
    if (viewingRequests.current.has(orderId)) return;
    viewingRequests.current.add(orderId);
    try {
      const { data, error } = await database().rpc('mark_order_viewed', { p_order_id: orderId }).single();
      if (error) throw error;
      if (!alive.current) return;
      ++viewsRevision.current;
      setViews(current => [...current.filter(v => v.order_id !== data.order_id || v.user_id !== data.user_id), data]);
      void reloadViews();
    } finally { viewingRequests.current.delete(orderId); }
  }, [reloadViews]);

  const togglePin = useCallback(async (orderId: string) => {
    if (pinRequests.current.has(orderId)) return;
    pinRequests.current.add(orderId);
    try {
      const { data: pinned, error } = await database().rpc('toggle_order_pin', { p_order_id: orderId });
      if (error) throw error;
      if (!alive.current) return;
      ++pinsRevision.current;
      setPins(current => {
        if (pinned) {
          if (current.some(p => p.order_id === orderId)) return current;
          return [...current, { order_id: orderId, pinned_at: new Date().toISOString(), pinned_by: profile?.id ?? '' }];
        }
        return current.filter(p => p.order_id !== orderId);
      });
      void reloadPins();
    } finally { pinRequests.current.delete(orderId); }
  }, [profile?.id, reloadPins]);

  const reload = useCallback(async () => {
    const request = ++revision.current;
    setRefreshing(true);
    try {
      const [data, people] = await Promise.all([readAllOrders(), readAllProfiles()]);
      if (!alive.current || revision.current !== request) return;
      setOrders(data);
      setProfiles(new Map(people.map(p => [p.id, p])));
      setError(null);
      setLastUpdated(Date.now());
    } catch (err) {
      if (alive.current && revision.current === request) setError(errorMessage(err));
    } finally {
      if (alive.current && revision.current === request) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void reloadViews();
    void reloadPins();
    setLoading(true);
    void reload();
    let debounce: ReturnType<typeof setTimeout>;
    const queueReload = () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => { void reload(); void reloadViews(); void reloadPins(); }, 200);
    };
    const channel = database().channel(`warehouse-${profile?.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, queueReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, queueReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'order_views' }, () => { void reloadViews(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'order_pins' }, () => { void reloadPins(); })
      .subscribe(status => {
        if (!alive.current) return;
        if (status === 'SUBSCRIBED') { setRealtime('live'); queueReload(); }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') setRealtime('fallback');
      });
    // Polling také zachytí smazání, které Postgres Changes s RLS nemusí doručit.
    const interval = setInterval(() => { void reload(); void reloadViews(); void reloadPins(); }, 30_000);
    const visible = () => { if (document.visibilityState === 'visible') { void reload(); void reloadViews(); void reloadPins(); } };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', queueReload);
    return () => {
      alive.current = false;
      ++viewsRevision.current;
      ++pinsRevision.current;
      ++revision.current;
      clearTimeout(debounce);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', queueReload);
      void database().removeChannel(channel);
    };
  }, [profile?.id, reload, reloadViews, reloadPins]);

  const merge = useCallback((row: Order) => {
    // Zneplatní načítání zahájené před mutací, aby nepřepsalo nové lokální údaje.
    ++revision.current;
    setRefreshing(false);
    setOrders(current => [...current.filter(o => o.id !== row.id), row]);
    setLastUpdated(Date.now());
    setError(null);
  }, []);

  const create = useCallback(async (input: OrderInput) => {
    const { data, error: dbError } = await database().from('orders').insert(input).select().single();
    if (dbError) throw dbError;
    merge(data);
  }, [merge]);

  const update = useCallback(async (order: Order, input: OrderInput) => {
    const { data, error: dbError } = await database().from('orders').update(input).eq('id', order.id).eq('updated_at', order.updated_at).select().maybeSingle();
    if (dbError) throw dbError;
    if (!data) { void reload(); throw new Error('CONFLICT'); }
    merge(data);
  }, [merge, reload]);

  const remove = useCallback(async (order: Order) => {
    const { data, error: dbError } = await database().from('orders').delete().eq('id', order.id).eq('updated_at', order.updated_at).select('id');
    if (dbError) throw dbError;
    if (!data.length) { void reload(); throw new Error('CONFLICT'); }
    ++revision.current;
    setRefreshing(false);
    setOrders(current => current.filter(o => o.id !== order.id));
    setLastUpdated(Date.now());
  }, [reload]);

  const ship = useCallback(async (order: Order) => {
    const { data, error: dbError } = await database().rpc('ship_order', { p_order_id: order.id }).single();
    if (dbError) { void reload(); throw dbError; }
    merge(data);
  }, [merge, reload]);

  const pack = useCallback(async (order: Order, productIndex: number, delta: 1 | -1, stage: 'prepared' | 'packed' = 'packed') => {
    if (packingRequests.current.has(order.id)) return;
    const product = order.products?.[productIndex];
    if (!product) throw new Error('CONFLICT');
    packingRequests.current.add(order.id);
    setPackingBusyOrders(new Set(packingRequests.current));
    try {
      const { data, error: dbError } = await database().rpc(stage === 'prepared' ? 'prepare_product' : 'pack_product', { p_order_id: order.id, p_product_index: productIndex, p_delta: delta, p_expected_product: product }).single();
      if (dbError) { void reload(); throw dbError; }
      merge(data);
    } finally {
      packingRequests.current.delete(order.id);
      setPackingBusyOrders(new Set(packingRequests.current));
    }
  }, [merge, reload]);

  const pinnedSet = useMemo(() => new Set(pins.map(p => p.order_id)), [pins]);
  const isPinned = useCallback((orderId: string) => pinnedSet.has(orderId), [pinnedSet]);

  const value = useMemo(() => ({
    orders, profiles, loading, refreshing, error, realtime, lastUpdated, reload, create, update, remove, ship, pack, packingBusyOrders,
    views, viewsReady, viewsError, markViewed,
    pins, pinnedSet, pinsReady, pinsError, togglePin, isPinned,
  }), [orders, profiles, loading, refreshing, error, realtime, lastUpdated, reload, create, update, remove, ship, pack, packingBusyOrders, views, viewsReady, viewsError, markViewed, pins, pinnedSet, pinsReady, pinsError, togglePin, isPinned]);
  return <OrdersContext.Provider value={value}>{children}</OrdersContext.Provider>;
}
export function useOrders() {
  const context = useContext(OrdersContext);
  if (!context) throw new Error('OrdersProvider nebyl inicializován.');
  return context;
}
