import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // Cache Components is the whole point of this project. It makes data fetching
  // dynamic by default and turns `"use cache"` into the opt-in for anything that
  // should live in the prerendered shell. It also implies PPR — the flagship
  // behaviour this app demonstrates on /events/[slug]:
  //   venue chrome + seat geometry  -> prerendered, painted instantly
  //   seat availability             -> uncached, streamed into <Suspense>
  cacheComponents: true,

  // Named cache profiles used with cacheLife(). The built-ins cover most of it;
  // `onsale` exists because the public event list is the one surface where we
  // deliberately want stale-while-revalidate rather than read-your-writes.
  cacheLife: {
    onsale: {
      stale: 30,
      revalidate: 60,
      expire: 3600,
    },
  },

  typedRoutes: true,

  images: {
    remotePatterns: [],
  },
}

export default nextConfig
