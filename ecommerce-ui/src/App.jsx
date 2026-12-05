// src/App.jsx
// Kerangka aplikasi murni React + CSS biasa: navigasi, AuthProvider, dan router.
import { Route, Routes } from 'react-router-dom'
import AuthProvider from './auth/AuthProvider'
import Navbar from './components/Navbar'
import RequireAuth from './components/RequireAuth'
import CartPage from './pages/CartPage'
import LoginPage from './pages/LoginPage'
import ProductDetailPage from './pages/ProductDetailPage'
import ProductListPage from './pages/ProductListPage'

export default function App() {
  return (
    <AuthProvider>
      <Navbar />
      <main className="container">
        <Routes>
          <Route path="/" element={<ProductListPage />} />
          <Route path="/products/:id" element={<ProductDetailPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/cart"
            element={
              <RequireAuth>
                <CartPage />
              </RequireAuth>
            }
          />
          <Route
            path="*"
            element={
              <div className="card" style={{ textAlign: 'center', padding: '3rem' }}>
                <h2>404 - Halaman Tidak Ditemukan</h2>
                <p className="muted">Halaman yang kamu tuju tidak tersedia.</p>
              </div>
            }
          />
        </Routes>
      </main>
    </AuthProvider>
  )
}
