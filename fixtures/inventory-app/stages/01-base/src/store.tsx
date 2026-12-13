import { createContext, useContext, useState, type ReactNode } from 'react';
import { seedProducts, type Product } from './data/products';

interface InventoryState {
  products: Product[];
  setProducts: (next: Product[]) => void;
}

const InventoryContext = createContext<InventoryState | null>(null);

export function InventoryProvider({ children }: { children: ReactNode }) {
  const [products, setProducts] = useState<Product[]>([...seedProducts]);
  return <InventoryContext.Provider value={{ products, setProducts }}>{children}</InventoryContext.Provider>;
}

export function useInventory(): InventoryState {
  const ctx = useContext(InventoryContext);
  if (!ctx) throw new Error('useInventory must be used inside InventoryProvider');
  return ctx;
}
