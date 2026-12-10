// src/pages/ProductListPage.jsx
// Halaman daftar produk: data produk dari product-service, rating dari review-service (CSS biasa).
import { useState } from 'react'
import { getProductsWithRating } from '../api/aggregate'
import { createProduct } from '../api/productApi'
import { useAuth } from '../auth/AuthContext'
import AsyncView from '../components/AsyncView'
import ProductCard from '../components/ProductCard'
import ProductForm from '../components/ProductForm'
import { useAsync } from '../hooks/useAsync'

export default function ProductListPage() {
  const { user } = useAuth()
  const { loading, data, error, reload } = useAsync(getProductsWithRating)
  const [showAddForm, setShowAddForm] = useState(false)
  const [notice, setNotice] = useState(null)

  async function handleCreateProduct(payload) {
    const created = await createProduct(payload)
    setShowAddForm(false)
    setNotice(`Produk "${created.name}" berhasil ditambahkan!`)
    reload()
  }

  return (
    <section>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '1rem',
          marginBottom: '1.5rem',
        }}
      >
        <div>
          <h1 style={{ margin: 0 }}>🛍️ KATALOG PRODUK</h1>
          <p
            style={{
              margin: '0.5rem 0 0',
              fontWeight: 700,
              color: 'var(--muted)',
            }}
          >
            Pilihan perangkat &amp; aksesoris terbaik dari database kami.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          {user?.role === 'admin' && (
            <button
              type="button"
              className="btn btn-green"
              onClick={() => {
                setShowAddForm((prev) => !prev)
                setNotice(null)
              }}
            >
              {showAddForm ? '✖ Tutup Form' : '➕ Tambah Produk'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-white"
            onClick={reload}
            title="Segarkan data"
          >
            🔄 Refresh
          </button>
        </div>
      </div>

      {notice && (
        <div className="alert alert-success">
          <span>✅</span>
          <p style={{ margin: 0 }}>{notice}</p>
        </div>
      )}

      {user?.role === 'admin' && showAddForm && (
        <ProductForm
          onSubmit={handleCreateProduct}
          onCancel={() => setShowAddForm(false)}
        />
      )}

      <AsyncView loading={loading} error={error} onRetry={reload}>
        {data && (
          <>
            {data.meta?.stale && (
              <div className="alert alert-info">
                <span>ℹ️</span>
                <p style={{ margin: 0 }}>
                  Daftar produk ditampilkan dari data terakhir yang tersimpan. Stok dan harga
                  mungkin belum yang terbaru.
                </p>
              </div>
            )}
            <div className="grid">
              {data.products.map((product) => (
                <ProductCard key={product.id} product={product} />
              ))}
            </div>
          </>
        )}
      </AsyncView>
    </section>
  )
}
