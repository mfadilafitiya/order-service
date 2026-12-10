import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { after, before, describe, it } from 'node:test'
import { createChaos } from '../tools/chaos.js'
import { startStubs } from '../tools/stubs.js'

const GATEWAY_PORT = 18080
const PRODUCT_STUB_PORT = 4000
const REVIEW_STUB_PORT = 4002
const PRODUCT_CHAOS_PORT = 4100
const REVIEW_CHAOS_PORT = 4102
const JWT_SECRET = 'test-secret-resilience-gateway-1234567890'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let stubs
let productChaos
let reviewChaos

before(async () => {
  stubs = startStubs({ productPort: PRODUCT_STUB_PORT, reviewPort: REVIEW_STUB_PORT })
  productChaos = createChaos({ target: `http://localhost:${PRODUCT_STUB_PORT}`, port: PRODUCT_CHAOS_PORT })
  reviewChaos = createChaos({ target: `http://localhost:${REVIEW_STUB_PORT}`, port: REVIEW_CHAOS_PORT })
  await Promise.all([productChaos.start(), reviewChaos.start()])
})

after(async () => {
  await Promise.all([productChaos.stop(), reviewChaos.stop(), stubs.stop()])
})

async function withGateway(fn, extraEnv = {}) {
  productChaos.set({ mode: 'ok' })
  reviewChaos.set({ mode: 'ok' })

  const child = spawn(process.execPath, ['index.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      PORT: String(GATEWAY_PORT),
      JWT_SECRET,
      PRODUCT_URL: `http://localhost:${PRODUCT_CHAOS_PORT}`,
      REVIEW_URL: `http://localhost:${REVIEW_CHAOS_PORT}`,
      PROXY_TIMEOUT_MS: '500',
      UPSTREAM_TIMEOUT_MS: '200',
      UPSTREAM_RETRIES: '2',
      RETRY_BASE_MS: '20',
      RETRY_CAP_MS: '50',
      REQUEST_BUDGET_MS: '1000',
      BREAKER_THRESHOLD: '3',
      BREAKER_RESET_MS: '700',
      STALE_MAX_MS: '60000',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Gateway gagal menyala tepat waktu')), 5000)
    child.stdout.on('data', (chunk) => {
      if (chunk.toString().includes(`http://localhost:${GATEWAY_PORT}`)) {
        clearTimeout(timer)
        resolve()
      }
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Gateway berhenti lebih awal dengan kode ${code}`))
    })
  })

  const req = async (path, options = {}) => {
    const res = await fetch(`http://localhost:${GATEWAY_PORT}${path}`, options)
    const body = await res.json().catch(() => null)
    return { status: res.status, headers: res.headers, body }
  }

  const api = {
    get: (path, headers = {}) => req(path, { headers }),
    post: (path, json, headers = {}) =>
      req(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(json),
      }),
    login: async (username) => {
      const res = await req('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: 'rahasia123' }),
      })
      return res.body.data.token
    },
  }

  try {
    return await fn(api)
  } finally {
    child.kill()
    await new Promise((resolve) => child.on('exit', resolve))
  }
}

describe('Skenario Resilience Gateway', () => {
  it('menjawab 504 saat service melewati batas proxyTimeoutMs', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'slow', delayMs: 900 })
      const res = await api.get('/products/1')
      assert.equal(res.status, 504)
      assert.match(res.body.message, /terlalu lama menjawab/)
    }))

  it('menjawab 502 saat koneksi service diputus', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      const res = await api.get('/products/1')
      assert.equal(res.status, 502)
      assert.match(res.body.message, /sedang bermasalah/)
    }))

  it('circuit breaker terbuka setelah gagal berturut-turut, lalu menolak tanpa menyentuh service', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      for (let i = 0; i < 3; i++) {
        assert.equal((await api.get('/products/1')).status, 502)
      }
      assert.equal(productChaos.hits(), 3)

      const res = await api.get('/products/1')
      assert.equal(res.status, 503)
      assert.ok(Number(res.headers.get('retry-after')) >= 1)
      assert.match(res.body.message, /sedang tidak tersedia/)

      for (let i = 0; i < 5; i++) {
        assert.equal((await api.get('/products/1')).status, 503)
      }
      assert.equal(productChaos.hits(), 3)
    }))

  it('circuit breaker pulih melalui half-open setelah jeda resetMs', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      for (let i = 0; i < 3; i++) assert.equal((await api.get('/products/1')).status, 502)
      assert.equal((await api.get('/products/1')).status, 503)

      productChaos.set({ mode: 'ok' })
      await sleep(750)
      assert.equal((await api.get('/products/1')).status, 200)
      assert.equal((await api.get('/products/1')).status, 200)
    }))

  it('jawaban 404 tidak membuka circuit breaker', () =>
    withGateway(async (api) => {
      for (let i = 0; i < 5; i++) {
        assert.equal((await api.get('/products/999')).status, 404)
      }
      assert.equal((await api.get('/products/1')).status, 200)
    }))

  it('/catalog mengulang kegagalan sementara (503) hingga berhasil', () =>
    withGateway(async (api) => {
      reviewChaos.set({ mode: 'failFirst', count: 2, status: 503 })
      const res = await api.get('/catalog')
      assert.equal(res.status, 200)
      assert.equal(res.body.data.length, 3)
      assert.equal(res.body.meta.stale, false)
      assert.deepEqual(res.body.meta.degraded, [])
      assert.equal(reviewChaos.hits(), 5)
    }))

  it('/catalog tidak mengulang status 500 dan mendegradasi rating secara anggun', () =>
    withGateway(async (api) => {
      reviewChaos.set({ mode: 'fail', status: 500 })
      const res = await api.get('/catalog')
      await sleep(50)
      assert.equal(res.status, 200)
      assert.equal(res.body.data.length, 3)
      assert.ok(res.body.data.every((p) => p.rating === null))
      assert.deepEqual(res.body.meta.degraded, ['review-service'])
      assert.equal(reviewChaos.hits(), 3)
    }))

  it('/catalog menghormati header Retry-After pada status 429', () =>
    withGateway(
      async (api) => {
        reviewChaos.set({ mode: 'failFirst', count: 1, status: 429, retryAfter: 1 })
        const started = Date.now()
        const res = await api.get('/catalog')
        const elapsed = Date.now() - started
        assert.equal(res.status, 200)
        assert.ok(elapsed >= 900, `Harus menunggu Retry-After ~1000ms, aktual: ${elapsed}ms`)
      },
      { REQUEST_BUDGET_MS: '2000' },
    ))

  it('/catalog memakai data cadangan (stale) saat product-service mati setelah pernah berhasil', () =>
    withGateway(async (api) => {
      const first = await api.get('/catalog')
      assert.equal(first.status, 200)
      assert.equal(first.body.meta.stale, false)

      productChaos.set({ mode: 'drop' })
      const second = await api.get('/catalog')
      assert.equal(second.status, 200)
      assert.equal(second.headers.get('x-cache'), 'stale')
      assert.equal(second.body.meta.stale, true)
      assert.equal(second.body.data.length, 3)
    }))

  it('/health/circuits hanya boleh diakses admin dan menampilkan status breaker', () =>
    withGateway(async (api) => {
      assert.equal((await api.get('/health/circuits')).status, 401)

      const budiToken = await api.login('budi')
      assert.equal((await api.get('/health/circuits', { Authorization: `Bearer ${budiToken}` })).status, 403)

      productChaos.set({ mode: 'drop' })
      for (let i = 0; i < 3; i++) await api.get('/products/1')

      const adminToken = await api.login('admin')
      const res = await api.get('/health/circuits', { Authorization: `Bearer ${adminToken}` })
      assert.equal(res.status, 200)
      const productBreaker = res.body.data.find((b) => b.name === 'product-service')
      assert.equal(productBreaker.state, 'open')
      assert.equal(productBreaker.failures, 3)
    }))
})
