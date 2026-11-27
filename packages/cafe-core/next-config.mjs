import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const coreDir = dirname(fileURLToPath(import.meta.url));

const DEFAULT_TRANSPILE_PACKAGES = ['motion', '@tampiloka/ui-core', '@tampiloka/cafe-core'];
const DEFAULT_SERVER_EXTERNAL_PACKAGES = ['@electric-sql/pglite', '@libsql/client', 'libsql'];
const DEFAULT_REMOTE_PATTERNS = [
  { protocol: 'https', hostname: 'images.unsplash.com', pathname: '/**' },
  { protocol: 'https', hostname: 'picsum.photos', port: '', pathname: '/**' },
];

const OVERRIDABLE_DATA_FILES = [
  'config/cafe.json',
  'content/menu.json',
  'content/tables.json',
];

function unique(items) {
  return [...new Set(items)];
}

/**
 * Create a Next.js config for a cafe client app backed by @tampiloka/cafe-core.
 * Redirects core's default config/cafe.json, content/menu.json, and content/tables.json
 * to the client app's own files when present in `appDir`.
 *
 * @param {string} appDir Absolute path to the client app directory (e.g. `import.meta.dirname`).
 * @param {import('next').NextConfig} [overrides] Optional NextConfig overrides.
 * @returns {import('next').NextConfig}
 */
export function createCafeNextConfig(appDir, overrides = {}) {
  const resolvedAppDir = resolve(appDir);
  const {
    transpilePackages = [],
    serverExternalPackages = [],
    images = {},
    webpack: userWebpack,
    ...restOverrides
  } = overrides;

  const fileAliases = {};
  for (const relPath of OVERRIDABLE_DATA_FILES) {
    const appFile = resolve(resolvedAppDir, relPath);
    if (existsSync(appFile)) {
      fileAliases[resolve(coreDir, relPath)] = appFile;
    }
  }

  return {
    reactStrictMode: true,
    devIndicators: false,
    allowedDevOrigins: ['127.0.0.1', 'localhost'],
    typescript: {
      ignoreBuildErrors: false,
    },
    ...restOverrides,
    transpilePackages: unique([...DEFAULT_TRANSPILE_PACKAGES, ...transpilePackages]),
    serverExternalPackages: unique([...DEFAULT_SERVER_EXTERNAL_PACKAGES, ...serverExternalPackages]),
    images: {
      ...images,
      remotePatterns: [
        ...DEFAULT_REMOTE_PATTERNS,
        ...(images.remotePatterns ?? []),
      ],
    },
    webpack: (config, context) => {
      config.resolve = config.resolve || {};
      config.resolve.alias = {
        ...(config.resolve.alias || {}),
        ...fileAliases,
      };
      if (context.isServer) {
        const existing = Array.isArray(config.externals)
          ? config.externals
          : config.externals
            ? [config.externals]
            : [];
        config.externals = [...existing, '@libsql/client', 'libsql'];
      }
      if (context.dev && process.env.DISABLE_HMR === 'true') {
        config.watchOptions = {
          ignored: /.*/,
        };
      }
      return typeof userWebpack === 'function' ? userWebpack(config, context) : config;
    },
  };
}

export default createCafeNextConfig;
