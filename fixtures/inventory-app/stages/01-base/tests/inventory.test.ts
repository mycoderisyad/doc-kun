import { describe, expect, it } from 'vitest';
import { addStock, totalUnits } from '../src/inventory';
import { seedProducts } from '../src/data/products';

describe('addStock', () => {
  it('adds quantity to the selected product', () => {
    const next = addStock(seedProducts, 'p-300', 5);
    expect(next.find((p) => p.id === 'p-300')?.stock).toBe(8);
  });
  it('rejects unknown products', () => {
    expect(() => addStock(seedProducts, 'nope', 1)).toThrow('Unknown product');
  });
});

describe('totalUnits', () => {
  it('sums stock across products', () => {
    expect(totalUnits(seedProducts)).toBe(63);
  });
});
