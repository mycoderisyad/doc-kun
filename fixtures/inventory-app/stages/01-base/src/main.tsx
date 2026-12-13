import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { InventoryProvider } from './store';
import { InventoryList } from './pages/InventoryList';
import { StockEntry } from './pages/StockEntry';
import './styles.css';

function App() {
  return (
    <InventoryProvider>
      <header className="topbar">
        <strong>Inventory</strong>
        <nav aria-label="Main">
          <Link to="/" data-testid="nav-inventory">Stock levels</Link>
          <Link to="/stock" data-testid="nav-stock-entry">Record stock</Link>
        </nav>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<InventoryList />} />
          <Route path="/stock" element={<StockEntry />} />
        </Routes>
      </main>
    </InventoryProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
