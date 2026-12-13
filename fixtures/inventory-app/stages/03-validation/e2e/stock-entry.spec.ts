import { expect, test } from '@playwright/test';

test('record incoming stock', async ({ page }) => {
  await page.goto('/stock');
  await page.getByTestId('product-select').selectOption('p-300');
  await page.getByTestId('quantity-input').fill('5');
  await page.getByRole('button', { name: 'Record stock' }).click();
  await expect(page.getByTestId('success-banner')).toContainText('Desk Lamp now has 8 units');
});

test('rejects a zero quantity', async ({ page }) => {
  await page.goto('/stock');
  await page.getByTestId('quantity-input').fill('0');
  await page.getByRole('button', { name: 'Record stock' }).click();
  await expect(page.getByTestId('quantity-error')).toHaveText('Quantity must be a whole number of at least 1.');
});
