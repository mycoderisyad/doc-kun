export interface Product {
  id: string;
  name: string;
  sku: string;
  stock: number;
}

/** Deterministic seed data used by the app and its tests. */
export const seedProducts: readonly Product[] = [
  { id: 'p-100', name: 'Blue Notebook', sku: 'NB-100', stock: 12 },
  { id: 'p-200', name: 'Gel Pen (Black)', sku: 'PN-200', stock: 48 },
  { id: 'p-300', name: 'Desk Lamp', sku: 'LM-300', stock: 3 },
];
