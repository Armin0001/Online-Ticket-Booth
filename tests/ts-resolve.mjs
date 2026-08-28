import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * Resolve extensionless relative imports to their `.ts` files.
 *
 * The app is written for a bundler, so it imports `'../venue'`, not
 * `'../venue.ts'`. Node's ESM resolver requires the extension. Rather than
 * scatter `.ts` suffixes through application source to suit the test runner,
 * this hook teaches the runner the bundler's convention.
 */
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/i.test(specifier)) {
    for (const candidate of [specifier + '.ts', specifier + '/index.ts']) {
      const url = new URL(candidate, context.parentURL)
      if (existsSync(fileURLToPath(url))) return next(candidate, context)
    }
  }
  return next(specifier, context)
}
