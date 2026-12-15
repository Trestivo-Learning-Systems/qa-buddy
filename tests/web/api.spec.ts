import { test, expect } from '@playwright/test';

test.describe('orders API', () => {
  test('rejects an empty cart', async ({ request }) => {
    const res = await request.post('/api/order', { data: { items: [] } });
    expect(res.status()).toBe(400);
    expect(await res.json()).toEqual({ error: 'Cart is empty' });
  });

  test('rejects unknown items', async ({ request }) => {
    const res = await request.post('/api/order', { data: { items: [{ id: 'nope', qty: 1 }] } });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toContain('Unknown item');
  });

  test('computes subtotal, tax and total', async ({ request }) => {
    const res = await request.post('/api/order', {
      data: { items: [{ id: 'coffee', qty: 2 }, { id: 'mug', qty: 1 }] },
    });
    expect(res.status()).toBe(201);
    const order = await res.json();
    expect(order.subtotalCents).toBe(4300);
    expect(order.taxCents).toBe(430);
    expect(order.totalCents).toBe(4730);
    expect(order.orderId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('lists the catalog', async ({ request }) => {
    const res = await request.get('/api/items');
    expect(res.ok()).toBeTruthy();
    const items = await res.json();
    expect(items.map((item: { id: string }) => item.id)).toEqual(['coffee', 'grinder', 'mug']);
  });
});
