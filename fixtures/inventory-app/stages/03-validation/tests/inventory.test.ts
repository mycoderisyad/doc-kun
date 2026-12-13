import { describe, expect, it } from 'vitest';
import { addStock, totalUnits, validateQuantity } from '../src/inventory';
import { seedProducts } from '../src/data/products';

describe('addStock', () => {
  it('adds quantity to the selected product', () => {
    const next = addStock(seedProducts, 'p-300', 5);
    expect(next.find((p) => p.id === 'p-300')?.stock).toBe(8);
  });
  it('rejects unknown products', () => {
    expect(() => addStock(seedProducts, 'nope', 1)).toThrow('Unknown product');
  });
  it('rejects zero quantity', () => {
    expect(() => addStock(seedProducts, 'p-100', 0)).toThrow('at least 1');
  });
});

describe('validateQuantity', () => {
  it('accepts positive whole numbers', () => {
    expect(validateQuantity(3)).toBeNull();
  });
  it('rejects fractions and values below 1', () => {
    expect(validateQuantity(0)).not.toBeNull();
    expect(validateQuantity(1.5)).not.toBeNull();
  });
});

describe('totalUnits', () => {
  it('sums stock across products', () => {
    expect(totalUnits(seedProducts)).toBe(63);
  });
});
