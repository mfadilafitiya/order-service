import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CircuitOpenError } from '../failures.js'
import { backoffDelay, createBreaker, retry } from '../resilience.js'

const failing = (times, factory = (n) => new Error(`gagal #${n}`)) => {
  let calls = 0
  return {
    calls: () => calls,
    task: async () => {
      calls++
      if (calls <= times) throw factory(calls)
      return 'ok'
    },
  }
}

describe('backoffDelay', () => {
  it('menghitung jeda full jitter secara deterministik dan tidak melebihi capMs', () => {
    assert.equal(backoffDelay(0, { baseMs: 100, capMs: 1000 }, () => 0.5), 50)
    assert.equal(backoffDelay(1, { baseMs: 100, capMs: 1000 }, () => 0.5), 100)
    assert.equal(backoffDelay(2, { baseMs: 100, capMs: 1000 }, () => 0.5), 200)
    assert.equal(backoffDelay(5, { baseMs: 100, capMs: 1000 }, () => 0.9), 900)
  })
})

describe('retry', () => {
  const base = { retries: 2, baseMs: 100, capMs: 1000, random: () => 0.5 }

  it('langsung mengembalikan hasil jika percobaan pertama berhasil', async () => {
    const { task, calls } = failing(0)
    const result = await retry(task, { ...base, wait: async () => {} })
    assert.equal(result, 'ok')
    assert.equal(calls(), 1)
  })

  it('mengulang kegagalan sementara hingga berhasil', async () => {
    let clock = 0
    const waits = []
    const { task, calls } = failing(2)
    const result = await retry(task, {
      ...base,
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms)
        clock += ms
      },
    })
    assert.equal(result, 'ok')
    assert.equal(calls(), 3)
    assert.deepEqual(waits, [50, 100])
  })

  it('berhenti seketika jika shouldRetry mengembalikan false', async () => {
    const { task, calls } = failing(5)
    await assert.rejects(
      retry(task, {
        ...base,
        shouldRetry: () => false,
        wait: async () => {},
      }),
      /gagal #1/,
    )
    assert.equal(calls(), 1)
  })

  it('menghormati retryAfterMs jika lebih besar daripada jeda backoff', async () => {
    let clock = 0
    const waits = []
    const { task } = failing(1, () => Object.assign(new Error('429'), { retryAfterMs: 400 }))
    const result = await retry(task, {
      ...base,
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms)
        clock += ms
      },
    })
    assert.equal(result, 'ok')
    assert.deepEqual(waits, [400])
  })

  it('berhenti lebih awal kalau sisa anggaran tidak cukup untuk menunggu', async () => {
    let clock = 0
    const waits = []
    const { task, calls } = failing(10)
    await assert.rejects(
      retry(task, {
        ...base,
        budgetMs: 40,
        now: () => clock,
        wait: async (ms) => {
          waits.push(ms)
          clock += ms
        },
      }),
    )
    assert.equal(calls(), 1) // jeda 50 ms sudah melebihi sisa anggaran 40 ms
    assert.deepEqual(waits, [])
  })

  it('melempar error terakhir saat jatah percobaan habis', async () => {
    const { task, calls } = failing(10)
    await assert.rejects(
      retry(task, { ...base, wait: async () => {} }),
      /gagal #3/,
    )
    assert.equal(calls(), 3)
  })
})

describe('createBreaker', () => {
  it('terbuka setelah mencapai failureThreshold dan langsung menolak', async () => {
    let now = 1000
    const breaker = createBreaker({ name: 'svc', failureThreshold: 3, resetMs: 5000, now: () => now })

    for (let i = 0; i < 3; i++) {
      await assert.rejects(
        breaker.execute(async () => {
          throw new Error('down')
        }),
      )
    }

    assert.equal(breaker.snapshot().state, 'open')
    await assert.rejects(
      breaker.execute(async () => 'should-not-run'),
      (err) => err instanceof CircuitOpenError && err.retryAfterMs === 5000,
    )
  })

  it('berpindah ke half-open setelah resetMs, membatasi 1 probe, dan menutup saat sukses', async () => {
    let now = 1000
    const breaker = createBreaker({ name: 'svc', failureThreshold: 2, resetMs: 5000, now: () => now })

    for (let i = 0; i < 2; i++) {
      await assert.rejects(breaker.execute(async () => { throw new Error('err') }))
    }
    assert.equal(breaker.snapshot().state, 'open')

    now += 5000
    assert.equal(breaker.tryAcquire(), true)
    assert.equal(breaker.snapshot().state, 'half-open')
    assert.equal(breaker.tryAcquire(), false) // percobaan kedua ditolak selama probing

    breaker.recordSuccess()
    assert.equal(breaker.snapshot().state, 'closed')
    assert.equal(breaker.snapshot().failures, 0)
  })

  it('kembali open jika probe di half-open gagal, dan release mengembalikan jatah probe', () => {
    let now = 1000
    const breaker = createBreaker({ name: 'svc', failureThreshold: 1, resetMs: 3000, now: () => now })

    assert.equal(breaker.tryAcquire(), true)
    breaker.recordFailure()
    assert.equal(breaker.snapshot().state, 'open')

    now += 3000
    assert.equal(breaker.tryAcquire(), true) // half-open, probing = true
    breaker.release()
    assert.equal(breaker.tryAcquire(), true) // probing kembali tersedia setelah release

    breaker.recordFailure()
    assert.equal(breaker.snapshot().state, 'open')
  })

  it('tidak menghitung error bukan kegagalan service dan mengabaikan sukses terlambat saat open', async () => {
    let now = 1000
    const breaker = createBreaker({
      name: 'svc',
      failureThreshold: 2,
      resetMs: 5000,
      isFailure: (err) => err.isServerError === true,
      now: () => now,
    })

    await assert.rejects(breaker.execute(async () => { throw Object.assign(new Error('500'), { isServerError: true }) }))
    assert.equal(breaker.snapshot().failures, 1)

    // Error 404 (isServerError false) dianggap service sehat dan mereset hitungan
    await assert.rejects(breaker.execute(async () => { throw Object.assign(new Error('404'), { isServerError: false }) }))
    assert.equal(breaker.snapshot().failures, 0)

    // Buka breaker lalu uji recordSuccess tidak menutup saat masih open
    for (let i = 0; i < 2; i++) {
      await assert.rejects(breaker.execute(async () => { throw Object.assign(new Error('500'), { isServerError: true }) }))
    }
    assert.equal(breaker.snapshot().state, 'open')
    breaker.recordSuccess()
    assert.equal(breaker.snapshot().state, 'open')
  })
})
