/**
 * Preflight for a Redis instance.
 *
 *   node scripts/check-redis.mjs
 *
 * Reads REDIS_URL from .env.local (or the environment) and checks that the
 * server can actually do the things this app needs, which is more than "it
 * responds to PING". Managed free tiers sometimes restrict scripting or
 * pub/sub, and you would rather find that out here than from a seat map that
 * silently stops updating.
 *
 * Never prints the password. Host and port only.
 */

import { readFileSync, existsSync } from 'node:fs'

// Minimal .env.local reader, so this works without starting Next.js.
function loadEnvLocal() {
  for (const file of ['.env.local', '.env']) {
    if (!existsSync(file)) continue
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = /^\s*([A-Z_0-9]+)\s*=\s*(.*)\s*$/.exec(line)
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
    }
  }
}
loadEnvLocal()

const url = process.env.REDIS_URL
if (!url) {
  console.error('REDIS_URL is not set. Add it to .env.local first.')
  process.exit(1)
}

/** Host and port only. The password never reaches stdout. */
function describe(raw) {
  try {
    const u = new URL(raw)
    return {
      scheme: u.protocol.replace(':', ''),
      host: u.hostname,
      port: u.port || '6379',
      db: u.pathname && u.pathname !== '/' ? u.pathname.slice(1) : '0',
      auth: u.password ? 'password set' : 'no password',
      tls: u.protocol === 'rediss:',
    }
  } catch {
    return null
  }
}

const info = describe(url)
if (!info) {
  console.error(
    'REDIS_URL is not a valid URL. It should look like:\n' +
      '  redis://default:PASSWORD@host:6379\n' +
      '  rediss://default:PASSWORD@host:6379   (rediss = TLS)',
  )
  process.exit(1)
}

console.log('Target')
console.log('  scheme   ' + info.scheme + (info.tls ? '  (TLS)' : '  (no TLS)'))
console.log('  host     ' + info.host)
console.log('  port     ' + info.port)
console.log('  database ' + info.db)
console.log('  auth     ' + info.auth)
console.log('')

const { default: IORedis } = await import('ioredis')

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''))
}

const client = new IORedis(url, {
  maxRetriesPerRequest: 2,
  connectTimeout: 8000,
  lazyConnect: true,
})

let sub = null
const key = 'otb:preflight:' + Date.now().toString(36)

try {
  await client.connect()
  check('connects and authenticates', true)

  check('responds to PING', (await client.ping()) === 'PONG')

  const server = await client.info('server')
  const version = /redis_version:(\S+)/.exec(server)?.[1] ?? 'unknown'
  check('reports a server version', version !== 'unknown', 'redis ' + version)

  // The seat claim is a Lua script. Without EVAL, the whole store is dead.
  let evalOk = false
  try {
    const out = await client.eval("return {1, ARGV[1]}", 0, 'ok')
    evalOk = Array.isArray(out) && out[1] === 'ok'
  } catch (e) {
    check('runs Lua (EVAL)', false, e.message.slice(0, 80))
  }
  if (evalOk) check('runs Lua (EVAL)', true)

  // The claim script touches several keys in one call.
  let multiOk = false
  try {
    const out = await client.eval(
      "redis.call('SET', KEYS[1], '1'); redis.call('SET', KEYS[2], '2'); " +
        "return redis.call('GET', KEYS[1]) .. redis.call('GET', KEYS[2])",
      2,
      key + ':a',
      key + ':b',
      )
    multiOk = out === '12'
  } catch (e) {
    check('runs multi-key Lua scripts', false, e.message.slice(0, 80))
  }
  if (multiOk) check('runs multi-key Lua scripts', true)

  // Holds are SET ... PX. Without millisecond expiry there is no TTL.
  await client.set(key + ':ttl', 'x', 'PX', 400)
  const pttl = await client.pttl(key + ':ttl')
  check('supports millisecond expiry (PX)', pttl > 0 && pttl <= 400, 'pttl ' + pttl + 'ms')

  await new Promise((r) => setTimeout(r, 700))
  check('actually expires keys', (await client.exists(key + ':ttl')) === 0)

  // SET NX is the primitive behind a single-seat claim.
  await client.del(key + ':nx')
  const first = await client.set(key + ':nx', 'a', 'NX')
  const second = await client.set(key + ':nx', 'b', 'NX')
  check('SET NX rejects a second writer', first === 'OK' && second === null)

  // The SSE stream fans out over pub/sub.
  sub = new IORedis(url, { maxRetriesPerRequest: 2, connectTimeout: 8000 })
  const channel = key + ':chan'
  const got = await new Promise(async (resolve) => {
    const timer = setTimeout(() => resolve(false), 4000)
    sub.on('message', (ch, msg) => {
      if (ch === channel && msg === 'hello') {
        clearTimeout(timer)
        resolve(true)
      }
    })
    await sub.subscribe(channel)
    await client.publish(channel, 'hello')
  })
  check('delivers pub/sub messages', got, got ? '' : 'SSE fan-out would not work')

  await client.del(key + ':a', key + ':b', key + ':nx')
} catch (error) {
  check('connects and authenticates', false, error.message.slice(0, 120))
} finally {
  await Promise.allSettled([client.quit(), sub?.quit()])
}

const failed = results.filter((r) => !r.ok)
console.log('')
console.log(results.length - failed.length + '/' + results.length + ' checks passed')

if (failed.length > 0) {
  console.log('\nThis instance is not usable as-is. Failing:')
  for (const f of failed) console.log('  - ' + f.name)
  process.exit(1)
}
console.log('This instance can back the seat store.')
