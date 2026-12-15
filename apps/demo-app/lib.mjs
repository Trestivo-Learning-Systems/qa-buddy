export const TAX_RATE = 0.1;

export const catalog = [
  { id: 'coffee', name: 'Coffee beans', description: 'Single origin, 250 g', priceCents: 1250 },
  { id: 'grinder', name: 'Burr grinder', description: 'Conical burrs', priceCents: 8900 },
  { id: 'mug', name: 'Ceramic mug', description: '350 ml', priceCents: 1800 },
];

export function cartTotal(items) {
  return items.reduce((sum, item) => sum + item.priceCents * item.qty, 0);
}

export function orderTotal(items) {
  const subtotal = cartTotal(items);
  return subtotal + Math.round(subtotal * TAX_RATE);
}

export function formatMoney(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}
