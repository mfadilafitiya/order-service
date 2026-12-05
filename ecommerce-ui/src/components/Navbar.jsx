// src/components/Navbar.jsx
// Menu navigasi, nama user yang sedang login, dan tombol keluar (CSS biasa & Neo-Brutalism).
import { NavLink } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'

export default function Navbar() {
  const { user, logout } = useAuth()

  return (
    <header className="navbar">
      <nav>
        <NavLink to="/" className="brand-badge">
          ⚡ TOKO ONLINE
        </NavLink>
        <NavLink to="/" end>
          🛍️ Produk
        </NavLink>
        <NavLink to="/cart">
          🛒 Keranjang
        </NavLink>
      </nav>

      {user ? (
        <div className="user">
          <div className="user-selector-badge">
            <span>👤 {user.name}</span>
            {user.role === 'admin' && (
              <span
                className="badge-tag"
                style={{ background: 'var(--neo-yellow)', fontSize: '0.7rem' }}
              >
                admin
              </span>
            )}
          </div>
          <button
            type="button"
            className="btn btn-danger"
            style={{ padding: '0.45rem 0.95rem', fontSize: '0.9rem' }}
            onClick={logout}
          >
            Keluar
          </button>
        </div>
      ) : (
        <NavLink to="/login" className="btn btn-primary" style={{ padding: '0.45rem 1.1rem' }}>
          🔐 Masuk
        </NavLink>
      )}
    </header>
  )
}
