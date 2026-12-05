// src/pages/LoginPage.jsx
// Halaman login: username dan password, lalu kembali ke halaman yang tadi dituju (Neo-Brutalism).
import { useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { describeError } from '../utils/format'

export default function LoginPage() {
  const { user, notice, login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const from = location.state?.from ?? '/'

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)

  // Sudah login: tidak perlu melihat halaman ini.
  if (user) return <Navigate to={from} replace />

  async function handleSubmit(event) {
    event.preventDefault()
    setSubmitting(true)
    setError(null)

    try {
      await login(username, password)
      navigate(from, { replace: true })
    } catch (err) {
      setError(err)
      setSubmitting(false)
    }
  }

  return (
    <section className="login-wrapper">
      <div style={{ marginBottom: '1.25rem' }}>
        <h1 style={{ margin: 0 }}>🔐 MASUK</h1>
        <p style={{ margin: '0.6rem 0 0', fontWeight: 700, color: 'var(--muted)' }}>
          Masuk untuk mengakses keranjang, checkout, dan menulis ulasan.
        </p>
      </div>

      {notice && (
        <div className="alert alert-info">
          <span>ℹ️</span>
          <p style={{ margin: 0 }}>{notice}</p>
        </div>
      )}

      <form className="form" onSubmit={handleSubmit}>
        <label>
          <span>Username</span>
          <input
            type="text"
            value={username}
            autoComplete="username"
            placeholder="Masukkan username (contoh: budi)"
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        </label>

        <label>
          <span>Password</span>
          <input
            type="password"
            value={password}
            autoComplete="current-password"
            placeholder="Masukkan password"
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>

        {error && (
          <div className="alert alert-error" style={{ margin: 0 }}>
            <span>⚠️</span>
            <p style={{ margin: 0 }}>{describeError(error)}</p>
          </div>
        )}

        <button
          type="submit"
          className="btn btn-primary"
          style={{ width: '100%', padding: '0.8rem', fontSize: '1.05rem', marginTop: '0.25rem' }}
          disabled={submitting}
        >
          {submitting ? 'Memeriksa...' : '🔐 Masuk'}
        </button>
      </form>

      <div
        className="card"
        style={{
          marginTop: '1.25rem',
          padding: '1rem 1.25rem',
          background: 'var(--card-alt)',
        }}
      >
        <p className="muted" style={{ margin: '0 0 0.5rem', fontSize: '0.9rem' }}>
          Akun contoh untuk pengujian:
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
          <span className="badge-tag" style={{ background: 'var(--neo-yellow)' }}>
            budi
          </span>
          <span className="badge-tag" style={{ background: 'var(--neo-cyan)' }}>
            siti
          </span>
          <span className="badge-tag" style={{ background: 'var(--neo-pink)' }}>
            admin
          </span>
          <span style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--ink)' }}>
            Password: <code>rahasia123</code>
          </span>
        </div>
      </div>
    </section>
  )
}
