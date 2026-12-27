/** @type {import('next').NextConfig} */

const isVercel = process.env.VERCEL === '1' || Boolean(process.env.VERCEL);

const rawApiUrl = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:5000/api';
const backendOrigin = rawApiUrl.replace(/\/api\/?$/, '').replace('localhost', '127.0.0.1');

const ALLOWED_HTTPS_IMAGE_HOSTS = new Set(['zayanclassic.com', 'www.zayanclassic.com']);
try {
  const apiHost = new URL(backendOrigin).hostname;
  if (apiHost) ALLOWED_HTTPS_IMAGE_HOSTS.add(apiHost);
} catch {}

function resolveImageOrigin(rawOrigin, fallbackOrigin) {
  const trimmed = (rawOrigin || '').trim().replace(/\/+$/, '');
  if (!trimmed) return fallbackOrigin;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid INTERNAL_IMAGE_ORIGIN URL: "${trimmed}"`);
  }

  if (parsed.pathname && parsed.pathname !== '/') {
    throw new Error(`INTERNAL_IMAGE_ORIGIN must be an origin without a path (got "${trimmed}")`);
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost';

  if (parsed.protocol === 'http:') {
    if (!isLoopback) {
      throw new Error(`INTERNAL_IMAGE_ORIGIN over http: is only allowed for loopback hosts (got "${trimmed}")`);
    }
  } else if (parsed.protocol === 'https:') {
    if (!ALLOWED_HTTPS_IMAGE_HOSTS.has(host)) {
      throw new Error(`INTERNAL_IMAGE_ORIGIN host "${host}" is not in allowed origins`);
    }
  } else {
    throw new Error(`INTERNAL_IMAGE_ORIGIN must use http: or https: (got "${parsed.protocol}")`);
  }

  const frontendPort = String(process.env.PORT || '3000');
  if (isLoopback && (parsed.port || '80') === frontendPort) {
    throw new Error(`INTERNAL_IMAGE_ORIGIN cannot point to the Next.js server port (${frontendPort}) to prevent rewrite loops`);
  }

  return parsed.origin.replace('localhost', '127.0.0.1');
}

const imageOrigin = resolveImageOrigin(process.env.INTERNAL_IMAGE_ORIGIN, backendOrigin);

const nextConfig = {
  allowedDevOrigins: ['localhost', '127.0.0.1'],
  basePath: '',
  assetPrefix: '',
  reactStrictMode: true,
  ...(isVercel ? {} : { output: 'standalone' }),
  images: {
    formats: ['image/avif', 'image/webp'],
    qualities: [75, 80],
    remotePatterns: [
      { protocol: 'https', hostname: 'res.cloudinary.com' },
      { protocol: 'https', hostname: 'zayanclassic.com' },
      { protocol: 'https', hostname: 'www.zayanclassic.com' },
      { protocol: 'http', hostname: 'localhost' },
      { protocol: 'http', hostname: '127.0.0.1' },
    ],
  },
  async rewrites() {
    return [
      {
        source: '/uploads/:path*',
        destination: `${imageOrigin}/uploads/:path*`,
      },
    ];
  },
  async redirects() {
    return [
      {
        source: '/shop',
        destination: '/products',
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
