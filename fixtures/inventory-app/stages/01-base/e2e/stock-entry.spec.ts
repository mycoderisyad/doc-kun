import { expect, test } from '@playwright/test';

test('record incoming stock', async ({ page }) => {
  await page.goto('/stock');
  await page.getByTestId('product-select').selectOption('p-300');
  await page.getByTestId('quantity-input').fill('5');
  await page.getByTestId('save-stock').click();
  await expect(page.getByTestId('success-banner')).toContainText('Desk Lamp now has 8 units');
});
