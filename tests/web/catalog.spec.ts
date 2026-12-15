import { test, expect } from '../../packages/testkit/fixtures';

test.describe('storefront', () => {
  test('shows the catalog', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Pack Coffee Co.' })).toBeVisible();
    await expect(page.getByTestId('product-coffee')).toContainText('Coffee beans');
    await expect(page.getByTestId('product-grinder')).toContainText('$89.00');
    await expect(page.getByTestId('product-mug')).toBeVisible();
  });

  test('adding items updates the cart totals', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('product-coffee').getByRole('button', { name: 'Add to cart' }).click();
    await page.getByTestId('product-coffee').getByRole('button', { name: 'Add to cart' }).click();
    await page.getByTestId('product-mug').getByRole('button', { name: 'Add to cart' }).click();

    await expect(page.getByTestId('cart-line-coffee')).toHaveText('Coffee beans x2');
    await expect(page.getByTestId('subtotal')).toHaveText('$43.00');
    await expect(page.getByTestId('tax')).toHaveText('$4.30');
    await expect(page.getByTestId('total')).toHaveText('$47.30');
  });

  test('checkout confirms the order', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('product-grinder').getByRole('button', { name: 'Add to cart' }).click();
    await page.getByRole('button', { name: 'Place order' }).click();

    const confirmation = page.getByTestId('order-confirmation');
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toContainText('confirmed');
    await expect(confirmation).toContainText('$97.90');
    await expect(page.getByTestId('cart-items')).toBeEmpty();
  });

  test('@smoke UI total matches the order API', async ({ page, orderApi }) => {
    await page.goto('/');
    await page.getByTestId('product-coffee').getByRole('button', { name: 'Add to cart' }).click();
    await page.getByTestId('product-mug').getByRole('button', { name: 'Add to cart' }).click();

    const order = await orderApi.create([
      { id: 'coffee', qty: 1 },
      { id: 'mug', qty: 1 },
    ]);

    const expected = `$${(order.totalCents / 100).toFixed(2)}`;
    // Fails with DEMO_BUG=1: the UI omits tax from the displayed total.
    await expect(page.getByTestId('total')).toHaveText(expected);
  });
});
