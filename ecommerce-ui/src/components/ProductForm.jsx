// src/components/ProductForm.jsx
// Formulir Neo-Brutalism khusus admin untuk menambah atau mengubah data produk.
import { useState } from 'react'
import { describeError } from '../utils/format'

// Placeholder PNG 1x1 valid (<200 char sehingga UI menampilkan ikon produk otomatis bila admin tidak mengunggah gambar).
const DEFAULT_PLACEHOLDER_IMAGE =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

export default function ProductForm({ initialData = null, onSubmit, onCancel }) {
  const isEdit = Boolean(initialData)
  const [name, setName] = useState(initialData?.name ?? '')
  const [price, setPrice] = useState(
    initialData?.price !== undefined ? String(Number(initialData.price)) : '',
  )
  const [stock, setStock] = useState(
    initialData?.stock !== undefined ? String(initialData.stock) : '10',
  )
  const [description, setDescription] = useState(initialData?.description ?? '')
  const [imageBase64, setImageBase64] = useState(null)
  const [fileError, setFileError] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)

  function handleFileChange(event) {
    setFileError(null)
    const file = event.target.files?.[0]
    if (!file) {
      setImageBase64(null)
      return
    }
    if (file.size > 1.5 * 1024 * 1024) {
      setFileError('Ukuran file maksimal 1.5 MB agar aman saat di-encode ke Base64.')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImageBase64(reader.result)
      }
    }
    reader.onerror = () => setFileError('Gagal membaca file gambar.')
    reader.readAsDataURL(file)
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (fileError) return

    setSubmitting(true)
    setError(null)

    const payload = {
      name: name.trim(),
      price: Number(price),
      stock: Number(stock),
      description: description.trim(),
    }

    if (imageBase64) {
      payload.image = imageBase64
    } else if (!isEdit) {
      payload.image = DEFAULT_PLACEHOLDER_IMAGE
    }

    try {
      await onSubmit(payload)
    } catch (err) {
      setError(err)
      setSubmitting(false)
    }
  }

  return (
    <form
      className="form"
      onSubmit={handleSubmit}
      style={{ marginBottom: '1.75rem', background: 'var(--card-bg)' }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          borderBottom: '2px solid var(--ink)',
          paddingBottom: '0.75rem',
        }}
      >
        <h3 style={{ margin: 0 }}>
          {isEdit ? `✏️ Ubah Produk #${initialData.id}` : '➕ Tambah Produk Baru'}
        </h3>
        <span className="badge-tag" style={{ background: 'var(--neo-yellow)' }}>
          Admin Only
        </span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
        <label>
          <span>Nama Produk</span>
          <input
            type="text"
            value={name}
            placeholder="Contoh: Keyboard Gaming"
            onChange={(e) => setName(e.target.value)}
            required
          />
        </label>

        <label>
          <span>Harga (Rp)</span>
          <input
            type="number"
            min="1"
            value={price}
            placeholder="Contoh: 450000"
            onChange={(e) => setPrice(e.target.value)}
            required
          />
        </label>

        <label>
          <span>Stok</span>
          <input
            type="number"
            min="0"
            value={stock}
            onChange={(e) => setStock(e.target.value)}
            required
          />
        </label>
      </div>

      <label>
        <span>Deskripsi</span>
        <textarea
          rows="2"
          value={description}
          placeholder="Deskripsi singkat produk..."
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>

      <label>
        <span>
          Gambar Produk {isEdit ? '(opsional, kosongkan jika tidak diubah)' : '(opsional)'}
        </span>
        <input type="file" accept="image/*" onChange={handleFileChange} />
      </label>

      {fileError && (
        <div className="alert alert-error" style={{ margin: 0 }}>
          <span>⚠️</span>
          <p style={{ margin: 0 }}>{fileError}</p>
        </div>
      )}

      {error && (
        <div className="alert alert-error" style={{ margin: 0 }}>
          <span>⚠️</span>
          <p style={{ margin: 0 }}>{describeError(error)}</p>
        </div>
      )}

      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
        <button type="submit" className="btn btn-green" disabled={submitting}>
          {submitting
            ? 'Menyimpan...'
            : isEdit
              ? '💾 Simpan Perubahan'
              : '➕ Simpan Produk'}
        </button>
        <button type="button" className="btn btn-white" onClick={onCancel} disabled={submitting}>
          Batal
        </button>
      </div>
    </form>
  )
}
