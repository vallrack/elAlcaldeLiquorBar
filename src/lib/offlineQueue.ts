import { get, set, del } from 'idb-keyval';
import { supabase } from './supabaseClient';

export interface CartItem {
  product_id: string;
  name: string;
  price: number;
  quantity: number;
}

export interface PendingOrderPayload {
  idempotency_key: string;
  table_or_reference: string;
  items: { product_id: string; quantity: number; unit_price?: number }[];
  tip_amount?: number;
  created_at: string;
}

const CART_KEY = 'alb_active_cart';
const QUEUE_KEY = 'alb_offline_orders_queue';

// ── Carrito activo ────────────────────────────────────────────────────────────
export async function saveActiveCart(items: CartItem[]) {
  await set(CART_KEY, items);
}

export async function loadActiveCart(): Promise<CartItem[]> {
  return (await get<CartItem[]>(CART_KEY)) ?? [];
}

export async function clearActiveCart() {
  await del(CART_KEY);
}

// ── Cola offline ──────────────────────────────────────────────────────────────
export async function enqueueOfflineOrder(order: PendingOrderPayload) {
  const queue = (await get<PendingOrderPayload[]>(QUEUE_KEY)) ?? [];
  queue.push(order);
  await set(QUEUE_KEY, queue);
}

export async function getOfflineQueue(): Promise<PendingOrderPayload[]> {
  return (await get<PendingOrderPayload[]>(QUEUE_KEY)) ?? [];
}

export async function clearOfflineQueue() {
  await del(QUEUE_KEY);
}

/** Reintenta enviar todos los pedidos encolados al recuperar red. */
export async function flushOfflineOrders(): Promise<{ synced: number; remaining: number }> {
  const queue = await getOfflineQueue();
  if (queue.length === 0) return { synced: 0, remaining: 0 };

  const failed: PendingOrderPayload[] = [];
  let synced = 0;

  for (const order of queue) {
    let { error } = await supabase.rpc('create_order', {
      p_idempotency_key: order.idempotency_key,
      p_table_or_reference: order.table_or_reference,
      p_items: order.items,
      p_tip: order.tip_amount ?? 0,
    });

    if (error && (error.message?.includes('p_tip') || error.code === 'PGRST202' || error.message?.includes('schema cache'))) {
      const retry = await supabase.rpc('create_order', {
        p_idempotency_key: order.idempotency_key,
        p_table_or_reference: order.table_or_reference,
        p_items: order.items,
      });
      error = retry.error;
    }

    if (error) {
      failed.push(order);
    } else {
      synced++;
    }
  }

  await set(QUEUE_KEY, failed);
  return { synced, remaining: failed.length };
}
