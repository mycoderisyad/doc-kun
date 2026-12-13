import { useInventory } from '../store';
import { totalUnits } from '../inventory';
import { formatQuantity } from '../utils';

export function InventoryList() {
  const { products } = useInventory();
  return (
    <section>
      <h1>Stock levels</h1>
      <p data-testid="total-units">Total: {formatQuantity(totalUnits(products))}</p>
      <table data-testid="stock-table">
        <thead>
          <tr>
            <th>Product</th>
            <th>SKU</th>
            <th>In stock</th>
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <tr key={p.id} data-testid={`row-${p.id}`}>
              <td>{p.name}</td>
              <td>{p.sku}</td>
              <td>{formatQuantity(p.stock)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
