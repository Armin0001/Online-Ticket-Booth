export {} // top-level await needs this file to be a module

// A short hold window, set before anything reads the constant.
process.env.OTB_HOLD_TTL_MS ??= '2500'

const { memoryStore } = await import('../src/lib/store/memory.ts')
const { runStoreContract } = await import('./store-contract.ts')

/**
 * The in-process driver against the shared contract.
 *
 * This is the driver the app uses out of the box, and the one whose correctness
 * rests entirely on Node running a single event loop.
 */
runStoreContract('memory', async () => memoryStore())
