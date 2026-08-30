import { test } from 'node:test'

/**
 * The Redis driver against the same contract as the in-process one.
 *
 * Skipped unless REDIS_URL is set, so `npm test` stays runnable with nothing
 * installed. Run it with:
 *
 *   docker run -p 6379:6379 redis:7
 *   REDIS_URL=redis://127.0.0.1:6379/9 npm test
 *
 * Use a throwaway database number: the suite flushes it before running.
 */
process.env.OTB_HOLD_TTL_MS ??= '2500'

const url = process.env.REDIS_URL

if (!url) {
  test('redis driver (skipped: set REDIS_URL to run)', { skip: true }, () => {})
} else {
  const { default: IORedis } = await import('ioredis')

  // A clean database, so a previous run's keys can't make this one pass.
  const admin = new IORedis(url)
  await admin.flushdb()
  await admin.quit()

  const { redisStore } = await import('../src/lib/store/redis.ts')
  const { runStoreContract } = await import('./store-contract.ts')

  const store = await redisStore(url)
  runStoreContract('redis', async () => store)

  test('redis: teardown', async () => {
    await store.close()
  })
}
