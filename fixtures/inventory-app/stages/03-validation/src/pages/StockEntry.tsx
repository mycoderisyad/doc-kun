import { useState, type FormEvent } from 'react';
import { useInventory } from '../store';
import { addStock, validateQuantity } from '../inventory';
import { formatQuantity } from '../lib/format';

export function StockEntry() {
  const { products, setProducts } = useInventory();
  const [productId, setProductId] = useState(products[0]?.id ?? '');
  const [quantity, setQuantity] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const amount = Number(quantity);
    const problem = validateQuantity(amount);
    if (problem) {
      setError(problem);
      setMessage(null);
      return;
    }
    const next = addStock(products, productId, amount);
    setProducts(next);
    const updated = next.find((p) => p.id === productId);
    setError(null);
    setMessage(`Saved. ${updated?.name} now has ${formatQuantity(updated?.stock ?? 0)}.`);
    setQuantity('');
  }

  return (
    <section>
      <h1>Record incoming stock</h1>
      <form onSubmit={onSubmit} aria-label="Stock entry" noValidate>
        <label htmlFor="product">Product</label>
        <select id="product" name="product" data-testid="product-select" value={productId} onChange={(e) => setProductId(e.target.value)}>
          {products.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <label htmlFor="quantity">Quantity</label>
        <input id="quantity" name="quantity" type="number" min={1} data-testid="quantity-input" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        {error && (
          <p role="alert" data-testid="quantity-error" className="error">
            {error}
          </p>
        )}
        <button type="submit" data-testid="save-stock">Record stock</button>
      </form>
      {message && (
        <p role="status" data-testid="success-banner" className="banner">
          {message}
        </p>
      )}
    </section>
  );
}
