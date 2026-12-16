import { createServer } from 'node:http';
import { staff } from './staff.mjs';
import { randomUUID } from 'node:crypto';
import { catalog, cartTotal, orderTotal, formatMoney, TAX_RATE } from './lib.mjs';

const PORT = Number(process.env.APP_PORT ?? 4173);
const DEMO_BUG = process.env.DEMO_BUG === '1';

// DEMO_BUG=1 reproduces a real-world style bug (UI total omits tax) so the
// triage flow can be exercised with a red run: DEMO_BUG=1 npm test
function displayTotal(items) {
  return DEMO_BUG ? cartTotal(items) : orderTotal(items);
}

function page() {
  const cards = catalog
    .map(
      (item) => `
      <article class="card" data-testid="product-${item.id}">
        <h2>${item.name}</h2>
        <p>${item.description}</p>
        <p class="price" data-testid="price-${item.id}">${formatMoney(item.priceCents)}</p>
        <button type="button" data-add="${item.id}">Add to cart${item.id === 'coffee' ? '' : ' · ' + item.name}</button>
      </article>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Pack Coffee Co.</title>
  <style>
    :root { color-scheme: light dark; }
    body { font-family: system-ui, sans-serif; padding: 2rem; max-width: 960px; margin-inline: auto; }
    h1 { margin-top: 0; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem; }
    .card { border: 1px solid #8884; border-radius: 10px; padding: 1rem; }
    .card h2 { margin: 0 0 .25rem; font-size: 1.1rem; }
    .price { font-weight: 600; }
    button { padding: .5rem .8rem; border-radius: 8px; border: 1px solid #8886; cursor: pointer; }
    #cart { margin-top: 2rem; border-top: 1px solid #8884; padding-top: 1rem; }
    #cart-items { padding-left: 1.2rem; }
    .totals { display: grid; gap: .25rem; max-width: 260px; margin-left: auto; }
    .totals div { display: flex; justify-content: space-between; }
    .totals .grand { font-weight: 700; border-top: 1px solid #8884; padding-top: .25rem; }
    #order-confirmation { margin-top: 1rem; padding: 1rem; border-radius: 10px; background: #2e7d3220; }
    #order-confirmation[hidden] { display: none; }
    .error { color: #b3261e; }
  </style>
</head>
<body>
  <h1>Pack Coffee Co.</h1>
  <div class="grid">${cards}</div>

  <section id="cart" aria-labelledby="cart-heading">
    <h2 id="cart-heading">Cart</h2>
    <ul id="cart-items" data-testid="cart-items"></ul>
    <div class="totals">
      <div><span>Subtotal</span><span id="cart-subtotal" data-testid="subtotal">${formatMoney(0)}</span></div>
      <div><span>Tax (${TAX_RATE * 100}%)</span><span id="cart-tax" data-testid="tax">${formatMoney(0)}</span></div>
      <div class="grand"><span>Total</span><span id="order-total" data-testid="total">${formatMoney(displayTotal([]))}</span></div>
    </div>
    <p><button type="button" id="checkout">Place order</button></p>
    <div id="order-confirmation" data-testid="order-confirmation" role="status" hidden></div>
    <p id="checkout-error" class="error" role="alert" hidden></p>
  </section>

  <script>
    const catalog = ${JSON.stringify(catalog)};
    const cart = new Map();

    const money = (cents) => '$' + (cents / 100).toFixed(2);
    const el = (id) => document.getElementById(id);

    function renderCart() {
      const list = el('cart-items');
      list.innerHTML = '';
      let sub = 0;
      for (const [id, qty] of cart) {
        const item = catalog.find((i) => i.id === id);
        sub += item.priceCents * qty;
        const li = document.createElement('li');
        li.textContent = item.name + ' x' + qty;
        li.dataset.testid = 'cart-line-' + id;
        list.appendChild(li);
      }
      const tax = Math.round(sub * ${TAX_RATE});
      el('cart-subtotal').textContent = money(sub);
      el('cart-tax').textContent = money(tax);
      el('order-total').textContent = money(${DEMO_BUG ? 'sub' : 'sub + tax'});
    }

    for (const btn of document.querySelectorAll('[data-add]')) {
      btn.addEventListener('click', () => {
        const id = btn.dataset.add;
        cart.set(id, (cart.get(id) ?? 0) + 1);
        renderCart();
      });
    }

    el('checkout').addEventListener('click', async () => {
      const items = [...cart].map(([id, qty]) => ({ id, qty }));
      const res = await fetch('/api/order', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ items }),
      });
      const confirmation = el('order-confirmation');
      const error = el('checkout-error');
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        error.textContent = body.error ?? 'Order failed';
        error.hidden = false;
        return;
      }
      const order = await res.json();
      error.hidden = true;
      confirmation.hidden = false;
      confirmation.textContent = 'Order ' + order.orderId.slice(0, 8) + ' confirmed - ' + money(order.totalCents);
      cart.clear();
      renderCart();
    });

    renderCart();
  </script>
</body>
</html>`;
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

  try {
    if (url.pathname === '/staff') return staff(req,res);
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page());
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/items') {
      sendJson(res, 200, catalog);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/order') {
      const body = await readJson(req);
      const lines = Array.isArray(body.items) ? body.items : [];
      if (lines.length === 0) return sendJson(res, 400, { error: 'Cart is empty' });

      const items = [];
      for (const line of lines) {
        const product = catalog.find((p) => p.id === line.id);
        const qty = Number(line.qty);
        if (!product) return sendJson(res, 400, { error: `Unknown item: ${line.id}` });
        if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
          return sendJson(res, 400, { error: `Invalid quantity for ${line.id}` });
        }
        items.push({ ...product, qty });
      }

      const subtotal = cartTotal(items);
      const total = orderTotal(items);
      sendJson(res, 201, {
        orderId: randomUUID(),
        items: items.map(({ id, name, priceCents, qty }) => ({ id, name, priceCents, qty })),
        subtotalCents: subtotal,
        taxCents: total - subtotal,
        totalCents: total,
      });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal error' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[demo-app] listening on http://127.0.0.1:${PORT}${DEMO_BUG ? ' (DEMO_BUG=1)' : ''}`);
});
