import type { Product } from './data/products';

/** Returns an error message when `quantity` is not a whole number of at least 1, otherwise null. */
export function validateQuantity(quantity: number): string | null {
  if (!Number.isInteger(quantity) || quantity < 1) {
    return 'Quantity must be a whole number of at least 1.';
  }
  return null;
}

/** Returns a new product list with `quantity` added to the stock of `productId`. */
export function addStock(products: readonly Product[], productId: string, quantity: number): Product[] {
  const problem = validateQuantity(quantity);
  if (problem) {
    throw new Error(problem);
  }
  const found = products.some((p) => p.id === productId);
  if (!found) {
    throw new Error(`Unknown product: ${productId}`);
  }
  return products.map((p) => (p.id === productId ? { ...p, stock: p.stock + quantity } : p));
}

export function totalUnits(products: readonly Product[]): number {
  return products.reduce((sum, p) => sum + p.stock, 0);
}
