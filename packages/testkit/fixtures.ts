import { test as base, expect, type APIRequestContext } from '@playwright/test';

export interface Order {
  orderId: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

export interface OrderApi {
  create(items: Array<{ id: string; qty: number }>): Promise<Order>;
}

// Shared fixtures. The Windows fixture will join here once the runner lane
// exists (see tests/windows/README.md for the agent contract).
export const test = base.extend<{ orderApi: OrderApi }>({
  orderApi: async ({ request }, use) => {
    await use({
      async create(items) {
        const res = await request.post('/api/order', { data: { items } });
        if (!res.ok()) throw new Error(`order failed: ${res.status()} ${await res.text()}`);
        return (await res.json()) as Order;
      },
    });
  },
});

export { expect };

// Data-driven helper: expands [{ a: [1, 2] }] into [{ a: 1 }, { a: 2 }].
export function cases<T extends Record<string, readonly unknown[]>>(matrix: T): Array<{
  [K in keyof T]: T[K][number];
}> {
  const keys = Object.keys(matrix) as Array<keyof T>;
  return keys.reduce<Array<Record<string, unknown>>>(
    (rows, key) => rows.flatMap((row) => matrix[key].map((value) => ({ ...row, [key]: value }))),
    [{}],
  ) as Array<{ [K in keyof T]: T[K][number] }>;
}

export type { APIRequestContext };
