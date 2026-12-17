import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import { after, before, describe, it } from 'node:test'
import { propagationHeaders, requestContext } from '../context.js'
import { createLogger, sanitize } from '../logger.js'
import { createRegistry, metrics, quantile, registry, routeLabel, stats } from '../metrics.js'
import { createBreaker, retry } from '../resilience.js'
import { createChaos } from '../tools/chaos.js'
import { evaluate, windowOf } from '../tools/monitor.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// =========================================================================
// 1. Logger (6 uji)
// =========================================================================
describe('logger', () => {
  it('menulis satu baris JSON valid dengan field time, level, msg, dan base', () => {
    const lines = []
    const logger = createLogger({ service: 'gateway' }, { level: 'info', write: (l) => lines.push(l) })
    logger.info('request selesai', { status: 200, ms: 12 })

    assert.equal(lines.length, 1)
    const parsed = JSON.parse(lines[0])
    assert.ok(parsed.time)
    assert.equal(parsed.level, 'info')
    assert.equal(parsed.msg, 'request selesai')
    assert.equal(parsed.service, 'gateway')
    assert.equal(parsed.status, 200)
    assert.equal(parsed.ms, 12)
  })

  it('menyaring log di bawah ambang LOG_LEVEL', () => {
    const lines = []
    const logger = createLogger({ service: 'gateway' }, { level: 'warn', write: (l) => lines.push(l) })
    logger.debug('detail')
    logger.info('normal')
    logger.warn('peringatan')
    logger.error('gagal')

    assert.deepEqual(
      lines.map((l) => JSON.parse(l).level),
      ['warn', 'error'],
    )
  })

  it('menyembunyikan field sensitif seperti password, token, authorization, dan secret', () => {
    const cleaned = sanitize({
      userId: 1,
      password: 'rahasia',
      token: 'jwt-123',
      authorization: 'Bearer abc',
      jwtSecret: 'key',
      api_key: 'xyz',
    })
    assert.equal(cleaned.userId, 1)
    assert.equal(cleaned.password, '[disembunyikan]')
    assert.equal(cleaned.token, '[disembunyikan]')
    assert.equal(cleaned.authorization, '[disembunyikan]')
    assert.equal(cleaned.jwtSecret, '[disembunyikan]')
    assert.equal(cleaned.api_key, '[disembunyikan]')
  })

  it('mengubah objek Error menjadi field name, message, dan code', () => {
    const lines = []
    const logger = createLogger({}, { level: 'error', write: (l) => lines.push(l) })
    const err = Object.assign(new Error('koneksi putus'), { code: 'ECONNRESET' })
    logger.error('gagal', { error: err })

    const parsed = JSON.parse(lines[0])
    assert.equal(parsed.error.name, 'Error')
    assert.equal(parsed.error.message, 'koneksi putus')
    assert.equal(parsed.error.code, 'ECONNRESET')
  })

  it('child logger mewarisi field base dan menambah field baru', () => {
    const lines = []
    const parent = createLogger({ service: 'gateway' }, { level: 'info', write: (l) => lines.push(l) })
    const child = parent.child({ module: 'proxy' })
    child.info('uji child')

    const parsed = JSON.parse(lines[0])
    assert.equal(parsed.service, 'gateway')
    assert.equal(parsed.module, 'proxy')
  })

  it('menyertakan requestId secara otomatis ketika dipanggil di dalam requestContext', () => {
    const lines = []
    const logger = createLogger({ service: 'gateway' }, { level: 'info', write: (l) => lines.push(l) })
    const req = { get: () => 'req-valid-1234' }
    const res = { set: () => {} }
    requestContext(req, res, () => {
      logger.info('di dalam konteks')
    })

    const parsed = JSON.parse(lines[0])
    assert.equal(parsed.requestId, 'req-valid-1234')
  })
})

// =========================================================================
// 2. Context dan Request ID (5 uji)
// =========================================================================
describe('context dan requestId', () => {
  it('menerima X-Request-Id yang wajar dan memasangnya pada response header', () => {
    let headerSet = null
    const req = { get: (h) => (h.toLowerCase() === 'x-request-id' ? 'pesanan-0042' : undefined) }
    const res = { set: (k, v) => (headerSet = [k, v]) }

    requestContext(req, res, () => {
      assert.equal(req.id, 'pesanan-0042')
      assert.deepEqual(headerSet, ['X-Request-Id', 'pesanan-0042'])
    })
  })

  it('membuat UUID baru bila X-Request-Id tidak ada atau tidak valid', () => {
    const req1 = { get: () => undefined }
    const res1 = { set: () => {} }
    requestContext(req1, res1, () => {
      assert.match(req1.id, /^[0-9a-f-]{36}$/i)
    })

    const req2 = { get: () => 'abc\n{"forged":true}' }
    const res2 = { set: () => {} }
    requestContext(req2, res2, () => {
      assert.notEqual(req2.id, 'abc\n{"forged":true}')
      assert.match(req2.id, /^[0-9a-f-]{36}$/i)
    })
  })

  it('mempertahankan requestId melewati await di dalam rantai async', async () => {
    const req = { get: () => 'async-id-9999' }
    const res = { set: () => {} }
    await new Promise((resolve) => {
      requestContext(req, res, async () => {
        await sleep(10)
        assert.deepEqual(propagationHeaders(), { 'X-Request-Id': 'async-id-9999' })
        resolve()
      })
    })
  })

  it('memisahkan konteks antara dua request yang berjalan bersamaan', async () => {
    const seen = []
    const runOne = (id, delay) =>
      new Promise((resolve) => {
        requestContext({ get: () => id }, { set: () => {} }, async () => {
          await sleep(delay)
          seen.push({ expected: id, actual: propagationHeaders()['X-Request-Id'] })
          resolve()
        })
      })

    await Promise.all([runOne('req-alpha-111', 20), runOne('req-beta-222', 5)])
    assert.ok(seen.every((item) => item.expected === item.actual))
  })

  it('propagationHeaders mengembalikan objek kosong di luar request', () => {
    assert.deepEqual(propagationHeaders(), {})
  })
})

// =========================================================================
// 3. Metrics (7 uji)
// =========================================================================
describe('metrics', () => {
  it('counter menghitung tiap kombinasi label tanpa bergantung pada urutan key', () => {
    const reg = createRegistry()
    const c = reg.counter('uji_total', 'Contoh counter.')
    c.inc({ method: 'GET', status: 200 })
    c.inc({ status: 200, method: 'GET' }, 2)
    assert.equal(c.entries().length, 1)
    assert.equal(c.entries()[0].value, 3)
  })

  it('gauge mendukung inc, dec, set, dan fungsi collect dinamis', () => {
    const reg = createRegistry()
    const g = reg.gauge('uji_inflight', 'Inflight')
    g.inc()
    g.inc(2)
    g.dec()
    assert.equal(g.entries()[0].value, 2)
    g.set(0)
    assert.equal(g.entries()[0].value, 0)

    const dyn = reg.gauge('uji_dyn', 'Dinamis', () => [{ labels: { k: 'v' }, value: 7 }])
    assert.equal(dyn.entries()[0].value, 7)
  })

  it('histogram menghasilkan bucket kumulatif yang valid dan +Inf sama dengan _count', () => {
    const reg = createRegistry()
    const h = reg.histogram('uji_durasi', 'Durasi', [0.05, 0.1, 0.5])
    h.observe({ route: '/catalog' }, 0.02)
    h.observe({ route: '/catalog' }, 0.08)
    h.observe({ route: '/catalog' }, 1.2)

    const entry = h.entries()[0]
    assert.equal(entry.count, 3)
    assert.deepEqual(
      entry.buckets.map((b) => b.count),
      [1, 2, 2, 3],
    )
    assert.ok(reg.render().includes('uji_durasi_count{route="/catalog"} 3'))
  })

  it('escape karakter khusus pada nilai label agar format teks Prometheus tetap sah', () => {
    const reg = createRegistry()
    const c = reg.counter('uji_escape', 'Escape')
    c.inc({ path: 'a"b\\c\nd' })
    const rendered = reg.render()
    assert.ok(rendered.includes('path="a\\"b\\\\c\\nd"'))
  })

  it('routeLabel mengganti angka ID menjadi :id dan path tak dikenal menjadi other', () => {
    assert.equal(routeLabel('/products/42'), '/products/:id')
    assert.equal(routeLabel('/orders/15/pay'), '/orders/:id/pay')
    assert.equal(routeLabel('/acak-999-xyz'), 'other')
  })

  it('quantile menghitung persentil p50 dan p95 sesuai interpolasi linear bucket', () => {
    const buckets = [
      { le: 0.05, count: 60 },
      { le: 0.1, count: 85 },
      { le: 0.25, count: 95 },
      { le: 0.5, count: 98 },
      { le: 1, count: 99 },
      { le: 2.5, count: 100 },
      { le: Infinity, count: 100 },
    ]
    assert.equal(quantile(0.95, buckets), 0.25)
    assert.ok(Math.abs(quantile(0.5, buckets) - (50 / 60) * 0.05) < 1e-6)
    assert.equal(quantile(0.95, [{ le: 1, count: 0 }, { le: Infinity, count: 0 }]), null)
  })

  it('stats mengembalikan ringkasan JSON routes, latency, dan upstreams', () => {
    const before = stats()
    metrics.requests.inc({ method: 'GET', route: '/catalog', status: 200 })
    metrics.duration.observe({ route: '/catalog' }, 0.04)
    const after = stats()
    assert.equal(after.requests.total, before.requests.total + 1)
    assert.ok(Array.isArray(after.latency.buckets))
  })
})

// =========================================================================
// 4. Hook Resilience (5 uji)
// =========================================================================
describe('hook resilience', () => {
  it('retry memanggil onRetry sebelum menunggu dengan attempt, delayMs, dan error', async () => {
    const events = []
    let calls = 0
    await retry(
      async () => {
        calls++
        if (calls < 3) throw Object.assign(new Error('gagal sementara'), { status: 503 })
        return 'ok'
      },
      {
        retries: 2,
        baseMs: 100,
        capMs: 1000,
        random: () => 0.5,
        wait: async () => {},
        onRetry: (e) => events.push(e),
      },
    )
    assert.equal(events.length, 2)
    assert.equal(events[0].attempt, 1)
    assert.equal(events[0].delayMs, 50)
    assert.equal(events[1].attempt, 2)
    assert.equal(events[1].delayMs, 100)
  })

  it('retry tidak memanggil onRetry bila shouldRetry false atau anggaran habis', async () => {
    const events = []
    await assert.rejects(
      retry(
        async () => {
          throw new Error('400')
        },
        { retries: 2, baseMs: 100, capMs: 1000, shouldRetry: () => false, onRetry: (e) => events.push(e) },
      ),
    )
    assert.equal(events.length, 0)
  })

  it('createBreaker memanggil onStateChange saat closed -> open -> half-open -> closed', async () => {
    const transitions = []
    let now = 0
    const b = createBreaker({
      name: 'product-service',
      failureThreshold: 2,
      resetMs: 500,
      now: () => now,
      onStateChange: (t) => transitions.push(t),
    })

    for (let i = 0; i < 2; i++) {
      await assert.rejects(b.execute(async () => { throw new Error('down') }))
    }
    now += 600
    await b.execute(async () => 'ok')

    assert.deepEqual(transitions, [
      { name: 'product-service', from: 'closed', to: 'open' },
      { name: 'product-service', from: 'open', to: 'half-open' },
      { name: 'product-service', from: 'half-open', to: 'closed' },
    ])
  })

  it('createBreaker tidak melaporkan transisi jika state tidak berubah', async () => {
    const transitions = []
    const b = createBreaker({ name: 'cart-service', onStateChange: (t) => transitions.push(t) })
    await b.execute(async () => 'ok')
    await b.execute(async () => 'ok')
    assert.equal(transitions.length, 0)
  })

  it('createBreaker melaporkan half-open -> open bila percobaan pemulihan gagal', async () => {
    const transitions = []
    let now = 0
    const b = createBreaker({
      name: 'review-service',
      failureThreshold: 1,
      resetMs: 100,
      now: () => now,
      onStateChange: (t) => transitions.push(t),
    })
    await assert.rejects(b.execute(async () => { throw new Error('err') }))
    now += 150
    await assert.rejects(b.execute(async () => { throw new Error('still down') }))

    assert.deepEqual(
      transitions.map((t) => `${t.from}->${t.to}`),
      ['closed->open', 'open->half-open', 'half-open->open'],
    )
  })
})

// =========================================================================
// 5. Monitor: windowOf dan evaluate (7 uji)
// =========================================================================
describe('monitor', () => {
  const slow = (n, sec) => new Array(n).fill(sec)
  const statsOf = (durations, serverErrors) => {
    const reg = createRegistry()
    const h = reg.histogram('dur', 'dur', [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5])
    for (const d of durations) h.observe({ route: '/catalog' }, d)
    const buckets = h.entries()[0]?.buckets.map(({ le, count }) => ({ le: le === Infinity ? '+Inf' : le, count })) ?? []
    return {
      uptimeSeconds: 10,
      inflight: 0,
      requests: { total: durations.length, serverErrors },
      latency: { p50Ms: 0, p95Ms: 0, buckets },
    }
  }

  it('windowOf hanya menghitung selisih sejak pembacaan sebelumnya', () => {
    const before = statsOf(slow(100, 0.03), 0)
    const after = statsOf([...slow(100, 0.03), ...slow(10, 0.8)], 4)
    const win = windowOf(before, after, 5)
    assert.equal(win.requests, 10)
    assert.equal(win.serverErrors, 4)
    assert.equal(win.perSecond, 2)
    assert.ok(win.p95Ms > 500)
  })

  it('windowOf mereset baseline jika total request mengecil akibat gateway restart', () => {
    const before = statsOf(slow(50, 0.03), 2)
    const after = statsOf(slow(5, 0.02), 1)
    const win = windowOf(before, after, 3)
    assert.equal(win.requests, 5)
    assert.equal(win.serverErrors, 1)
    assert.equal(win.perSecond, null)
  })

  it('evaluate tidak memberi peringatan ketika seluruh komponen sehat', () => {
    const warnings = evaluate({
      gateway: { up: true, circuits: [{ name: 'product-service', state: 'closed' }] },
      services: [{ name: 'product-service', up: true }],
      window: { requests: 20, errorRate: 0, p95Ms: 50 },
    })
    assert.deepEqual(warnings, [])
  })

  it('evaluate memberi peringatan bila gateway tidak bisa dihubungi', () => {
    const warnings = evaluate({ gateway: { up: false }, services: [], window: {} })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /gateway tidak bisa dihubungi/)
  })

  it('evaluate memberi peringatan bila salah satu service gagal /health', () => {
    const warnings = evaluate({
      gateway: { up: true, circuits: [] },
      services: [{ name: 'review-service', up: false }],
      window: { requests: 0, errorRate: 0, p95Ms: null },
    })
    assert.ok(warnings.some((w) => w.includes('review-service tidak menjawab /health')))
  })

  it('evaluate memberi peringatan bila circuit breaker tidak closed', () => {
    const warnings = evaluate({
      gateway: { up: true, circuits: [{ name: 'product-service', state: 'open' }] },
      services: [],
      window: { requests: 0, errorRate: 0, p95Ms: null },
    })
    assert.ok(warnings.some((w) => w.includes('circuit breaker product-service sedang open')))
  })

  it('evaluate menghormati minRequests untuk errorRate dan memeriksa batas p95', () => {
    const lowTraffic = evaluate({
      gateway: { up: true, circuits: [] },
      services: [],
      window: { requests: 2, errorRate: 0.5, p95Ms: 1200 },
    })
    assert.ok(!lowTraffic.some((w) => w.includes('5xx')))
    assert.ok(lowTraffic.some((w) => w.includes('p95 1200 ms')))
  })
})

// =========================================================================
// 6. Integrasi Gateway Sungguhan (14 uji)
// =========================================================================
describe('Observability Gateway Sungguhan', () => {
  const GATEWAY_PORT = 18081
  const PRODUCT_PORT = 4010
  const REVIEW_PORT = 4012
  const CART_PORT = 4011
  const ORDER_PORT = 4013
  const PRODUCT_CHAOS_PORT = 4110
  const REVIEW_CHAOS_PORT = 4112
  const JWT_SECRET = 'test-secret-observability-gateway-1234567890'

  const seen = { product: [], review: [] }
  let productChaos
  let reviewChaos
  let extraServers = []

  const products = [
    { id: 1, name: 'Kopi', price: '45000.00', stock: 10 },
    { id: 2, name: 'Teh', price: '25000.00', stock: 5 },
  ]

  before(async () => {
    const mkServer = (handler, port) =>
      new Promise((resolve) => {
        const srv = http.createServer(handler).listen(port, () => resolve(srv))
        extraServers.push(srv)
      })

    await mkServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ status: 'ok' }))
      }
      seen.product.push({ url: req.url, requestId: req.headers['x-request-id'] })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (req.url === '/products') return res.end(JSON.stringify({ message: 'ok', data: products }))
      if (req.url.startsWith('/products/')) return res.end(JSON.stringify({ message: 'ok', data: products[0] }))
      res.end(JSON.stringify({ message: 'ok' }))
    }, PRODUCT_PORT)

    await mkServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ status: 'ok' }))
      }
      seen.review.push({ url: req.url, requestId: req.headers['x-request-id'] })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          message: 'ok',
          data: { summary: { average_rating: 5, total_reviews: 1 }, reviews: [] },
        }),
      )
    }, REVIEW_PORT)

    await mkServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok' }))
    }, CART_PORT)

    await mkServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok' }))
    }, ORDER_PORT)

    productChaos = createChaos({ target: `http://127.0.0.1:${PRODUCT_PORT}`, port: PRODUCT_CHAOS_PORT })
    reviewChaos = createChaos({ target: `http://127.0.0.1:${REVIEW_PORT}`, port: REVIEW_CHAOS_PORT })
    await Promise.all([productChaos.start(), reviewChaos.start()])
  })

  after(async () => {
    await Promise.all([
      productChaos.stop(),
      reviewChaos.stop(),
      ...extraServers.map((s) => new Promise((r) => (s.closeAllConnections(), s.close(r)))),
    ])
  })

  async function withGateway(fn, extraEnv = {}) {
    productChaos.set({ mode: 'ok' })
    reviewChaos.set({ mode: 'ok' })
    seen.product.length = 0
    seen.review.length = 0

    let rawOutput = ''
    const child = spawn(process.execPath, ['index.js'], {
      cwd: new URL('..', import.meta.url),
      env: {
        ...process.env,
        PORT: String(GATEWAY_PORT),
        JWT_SECRET,
        PRODUCT_URL: `http://127.0.0.1:${PRODUCT_CHAOS_PORT}`,
        REVIEW_URL: `http://127.0.0.1:${REVIEW_CHAOS_PORT}`,
        CART_URL: `http://127.0.0.1:${CART_PORT}`,
        ORDER_URL: `http://127.0.0.1:${ORDER_PORT}`,
        PROXY_TIMEOUT_MS: '500',
        UPSTREAM_TIMEOUT_MS: '250',
        UPSTREAM_RETRIES: '2',
        RETRY_BASE_MS: '15',
        RETRY_CAP_MS: '50',
        REQUEST_BUDGET_MS: '900',
        BREAKER_THRESHOLD: '3',
        BREAKER_RESET_MS: '600',
        LOG_LEVEL: 'debug',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    child.stdout.on('data', (c) => (rawOutput += c.toString()))
    child.stderr.on('data', (c) => (rawOutput += c.toString()))

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Gateway tidak menyala')), 5000)
      const onChunk = (c) => {
        if (c.toString().includes(`http://localhost:${GATEWAY_PORT}`)) {
          clearTimeout(timer)
          resolve()
        }
      }
      child.stdout.on('data', onChunk)
      child.on('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`Gateway keluar kode ${code}: ${rawOutput}`))
      })
    })

    const parseLogs = () =>
      rawOutput
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('{'))
        .map((l) => JSON.parse(l))

    const req = async (path, options = {}) => {
      const res = await fetch(`http://127.0.0.1:${GATEWAY_PORT}${path}`, options)
      const text = await res.text()
      let body = null
      try {
        body = JSON.parse(text)
      } catch {
        body = null
      }
      return { status: res.status, headers: res.headers, text, body }
    }

    const api = {
      get: (path, { id, headers = {} } = {}) =>
        req(path, { headers: { ...(id ? { 'X-Request-Id': id } : {}), ...headers } }),
      login: async (username, password = 'rahasia123') => {
        const res = await req('/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        })
        return res.body?.data?.token
      },
      logs: () => parseLogs(),
      logsOf: (id) => parseLogs().filter((e) => e.requestId === id),
      raw: () => rawOutput,
    }

    try {
      return await fn(api)
    } finally {
      child.kill()
      await new Promise((resolve) => child.on('exit', resolve))
    }
  }

  it('ID dari client dikembalikan, dicatat di log, dan sampai ke service lewat proxy', () =>
    withGateway(async (api) => {
      const res = await api.get('/products/1', { id: 'uji-proxy-0001' })
      await sleep(50)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('x-request-id'), 'uji-proxy-0001')
      assert.deepEqual(seen.product, [{ url: '/products/1', requestId: 'uji-proxy-0001' }])
      const access = api.logsOf('uji-proxy-0001').find((e) => e.msg === 'request selesai')
      assert.equal(access.path, '/products/1')
      assert.equal(access.status, 200)
      assert.equal(typeof access.ms, 'number')
    }))

  it('meneruskan X-Request-Id ke semua panggilan di /catalog', () =>
    withGateway(async (api) => {
      const res = await api.get('/catalog', { id: 'katalog-trace-01' })
      await sleep(50)
      assert.equal(res.status, 200)
      assert.ok(seen.product.some((p) => p.url === '/products' && p.requestId === 'katalog-trace-01'))
      assert.equal(seen.review.length, 2)
      assert.ok(seen.review.every((r) => r.requestId === 'katalog-trace-01'))
    }))

  it('membuat UUID baru bila X-Request-Id kosong atau mengandung karakter terlarang', () =>
    withGateway(async (api) => {
      const r1 = await api.get('/products/1')
      assert.match(r1.headers.get('x-request-id'), /^[0-9a-f-]{36}$/i)
      const r2 = await api.get('/products/1', { id: 'bad!' })
      assert.match(r2.headers.get('x-request-id'), /^[0-9a-f-]{36}$/i)
    }))

  it('menyertakan header CORS Access-Control-Expose-Headers: X-Request-Id', () =>
    withGateway(async (api) => {
      const res = await api.get('/products/1', { headers: { Origin: 'http://localhost:5173' } })
      assert.match(res.headers.get('access-control-expose-headers') ?? '', /X-Request-Id/i)
    }))

  it('log login tidak memuat password maupun token', () =>
    withGateway(async (api) => {
      const wrong = await api.login('budi', 'password-salah-999')
      assert.equal(wrong, undefined)
      const token = await api.login('budi', 'rahasia123')
      await api.get('/auth/me', { headers: { Authorization: `Bearer ${token}` } })
      await sleep(60)
      const logs = api.logs()
      assert.ok(logs.some((e) => e.msg === 'login gagal'))
      assert.ok(logs.some((e) => e.msg === 'login berhasil' && e.userId === 1))
      assert.ok(!api.raw().includes('rahasia123'))
      assert.ok(!api.raw().includes('password-salah-999'))
      assert.ok(!api.raw().includes(token))
    }))

  it('mencatat kejadian retry pada log dan menambah counter retries di /metrics', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'failFirst', count: 2, status: 503 })
      const res = await api.get('/catalog', { id: 'katalog-retry-test' })
      assert.equal(res.status, 200)
      const token = await api.login('admin')
      const m = await api.get('/metrics', { headers: { Authorization: `Bearer ${token}` } })
      await sleep(50)
      const retries = api.logsOf('katalog-retry-test').filter((e) => e.msg === 'mengulang panggilan ke service')
      assert.equal(retries.length, 2)
      assert.ok(m.text.includes('gateway_upstream_retries_total{upstream="product-service"} 2'))
    }))

  it('mencatat perpindahan circuit breaker ke open dan penolakan request di proxy', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      for (let i = 0; i < 4; i++) await api.get('/products/1', { id: `breaker-drop-${i}` })
      await sleep(50)
      const logs = api.logs()
      assert.ok(logs.some((e) => e.msg === 'circuit breaker berpindah keadaan' && e.to === 'open'))
      assert.ok(logs.some((e) => e.msg === 'request ditolak circuit breaker' && e.upstream === 'product-service'))
    }))

  it('mencatat fallback degraded dan stale pada log', () =>
    withGateway(async (api) => {
      await api.get('/catalog')
      reviewChaos.set({ mode: 'fail', status: 500 })
      const r1 = await api.get('/catalog', { id: 'fb-review-01' })
      assert.equal(r1.status, 200)
      assert.deepEqual(r1.body.meta.degraded, ['review-service'])

      productChaos.set({ mode: 'drop' })
      const r2 = await api.get('/catalog', { id: 'fb-product-01' })
      assert.equal(r2.status, 200)
      assert.equal(r2.body.meta.stale, true)
      await sleep(50)

      assert.ok(api.logsOf('fb-review-01').some((e) => e.msg === 'katalog dikirim tanpa rating'))
      assert.ok(api.logsOf('fb-product-01').some((e) => e.msg === 'product-service gagal, memakai daftar produk cadangan'))
    }))

  it('/metrics hanya boleh diakses admin (401 anonim, 403 customer, 200 admin)', () =>
    withGateway(async (api) => {
      assert.equal((await api.get('/metrics')).status, 401)
      const budi = await api.login('budi')
      assert.equal((await api.get('/metrics', { headers: { Authorization: `Bearer ${budi}` } })).status, 403)
      const admin = await api.login('admin')
      const res = await api.get('/metrics', { headers: { Authorization: `Bearer ${admin}` } })
      assert.equal(res.status, 200)
      assert.match(res.headers.get('content-type') ?? '', /text\/plain/)
    }))

  it('path karangan tidak menambah label route baru di /metrics (masuk ke other)', () =>
    withGateway(async (api) => {
      for (let i = 0; i < 10; i++) await api.get(`/acak-${i}-${Math.random()}`)
      const admin = await api.login('admin')
      const m = await api.get('/metrics', { headers: { Authorization: `Bearer ${admin}` } })
      assert.ok(!m.text.includes('acak-'))
      assert.ok(m.text.includes('gateway_http_requests_total{method="GET",route="other",status="404"} 10'))
    }))

  it('/health/stats hanya untuk admin dan mengembalikan ringkasan JSON', () =>
    withGateway(async (api) => {
      assert.equal((await api.get('/health/stats')).status, 401)
      const admin = await api.login('admin')
      await api.get('/products/1')
      const res = await api.get('/health/stats', { headers: { Authorization: `Bearer ${admin}` } })
      assert.equal(res.status, 200)
      assert.equal(typeof res.body.data.requests.total, 'number')
      assert.ok(Array.isArray(res.body.data.latency.buckets))
      assert.ok(Array.isArray(res.body.data.routes))
    }))

  it('request ke /metrics dan /health/stats tidak menaikkan counter traffic pengguna', () =>
    withGateway(async (api) => {
      const admin = await api.login('admin')
      const s1 = await api.get('/health/stats', { headers: { Authorization: `Bearer ${admin}` } })
      await api.get('/metrics', { headers: { Authorization: `Bearer ${admin}` } })
      await api.get('/health/circuits', { headers: { Authorization: `Bearer ${admin}` } })
      const s2 = await api.get('/health/stats', { headers: { Authorization: `Bearer ${admin}` } })
      assert.equal(s2.body.data.requests.total, s1.body.data.requests.total)
    }))

  it('/metrics menampilkan gateway_breaker_state (0 closed, 2 open)', () =>
    withGateway(async (api) => {
      const admin = await api.login('admin')
      const m1 = await api.get('/metrics', { headers: { Authorization: `Bearer ${admin}` } })
      assert.ok(m1.text.includes('gateway_breaker_state{upstream="product-service"} 0'))

      productChaos.set({ mode: 'drop' })
      for (let i = 0; i < 3; i++) await api.get('/products/1')
      const m2 = await api.get('/metrics', { headers: { Authorization: `Bearer ${admin}` } })
      assert.ok(m2.text.includes('gateway_breaker_state{upstream="product-service"} 2'))
    }))

  it('query string tidak dicatat di access log maupun label metrics', () =>
    withGateway(async (api) => {
      await api.get('/products/1?secretToken=rahasia', { id: 'qs-hidden-001' })
      await sleep(50)
      const access = api.logsOf('qs-hidden-001').find((e) => e.msg === 'request selesai')
      assert.equal(access.path, '/products/1')
      assert.ok(!api.raw().includes('secretToken=rahasia'))
    }))
})
