import { request } from './http'
import { getCart } from './cartApi'
import { getProduct } from './productApi'
import { getProductReviews } from './reviewApi'

// Daftar produk beserta ringkasan rating.
// Penggabungannya dikerjakan gateway lewat /catalog, jadi browser cukup 1 panggilan.
// meta.stale: daftar produk berasal dari cadangan. meta.degraded: service yang sedang bermasalah.
export async function getProductsWithRating() {
  const { data, meta } = await request(import.meta.env.VITE_PRODUCT_URL, '/catalog')
  return { products: data, meta: meta ?? { stale: false, degraded: [] } }
}

// Detail satu produk beserta review-nya. Produk wajib ada, review boleh gagal.
export async function getProductDetail(productId) {
  const [productResult, reviewResult] = await Promise.allSettled([
    getProduct(productId),
    getProductReviews(productId),
  ])

  if (productResult.status === 'rejected') throw productResult.reason

  const rawReviews = reviewResult.status === 'fulfilled' ? reviewResult.value : null
  const reviews = rawReviews ? (rawReviews.reviews ? rawReviews : rawReviews.data ?? null) : null

  return {
    product: productResult.value,
    reviews: reviews,
  }
}

export async function getCartDetail(userId) {
  const cart = await getCart(userId)
  const items = await Promise.all(
    cart.items.map(async (item) => {
      try {
        const product = await getProduct(item.product_id)
        return { ...item, product }
      } catch {
        // produk sudah dihapus, atau product-service sedang bermasalah.
        return { ...item, product: null }
      }
    }),
  )

  const totalPrice = items.reduce(
    (sum, item) =>
      sum + (item.product ? Number(item.product.price) * item.quantity : 0),
    0,
  )

  return { items, totalPrice }
}
