import type { Product } from './data/products';

/** Returns a new product list with `quantity` added to the stock of `productId`. */
export function addStock(products: readonly Product[], productId: string, quantity: number): Product[] {
  const found = products.some((p) => p.id === productId);
  if (!found) {
    throw new Error(`Unknown product: ${productId}`);
  }
  return products.map((p) => (p.id === productId ? { ...p, stock: p.stock + quantity } : p));
}

export function totalUnits(products: readonly Product[]): number {
  return products.reduce((sum, p) => sum + p.stock, 0);
}
