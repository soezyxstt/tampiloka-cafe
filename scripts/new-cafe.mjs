#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfig } from '../packages/cafe-core/src/config/catalog.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const starterDir = join(rootDir, 'apps', 'starter');

function usage() {
  console.log(`Usage:
  pnpm new-cafe --slug <slug> [--name "<Brand Name>"] [--short-name <AB>] [--theme <theme>] [--color <#HEX>]
  pnpm new-cafe <slug> [Brand Name]
  pnpm new-cafe --slug <slug> --config <path-to-config/cafe.json>

Example:
  pnpm new-cafe --slug kopi-senja --name "Kopi Senja" --short-name KS --theme rounded --color "#8C3B24"`);
}

function parseArgs(argv) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error(`Missing value for --${key}`);
      }
      opts[key] = next;
      i++;
    } else {
      positional.push(arg);
    }
  }
  if (!opts.slug && positional[0]) opts.slug = positional[0];
  if (!opts.name && positional[1]) opts.name = positional[1];
  return opts;
}

function slugify(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function toTitle(slug) {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(' ');
}

function defaultShortName(name) {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase())
    .join('');
  return (letters || name.slice(0, 2).toUpperCase()).slice(0, 3);
}

const SKIP_ENTRIES = new Set(['node_modules', '.next', 'dist', 'dist-demos', '.local', '.env.local']);

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.slug) {
    usage();
    process.exit(opts.help ? 0 : 1);
  }

  const slug = slugify(opts.slug);
  if (!slug) {
    console.error('Error: --slug must contain letters or digits.');
    process.exit(1);
  }

  if (!existsSync(starterDir)) {
    console.error(`Error: starter template not found at ${starterDir}`);
    process.exit(1);
  }

  const targetDir = join(rootDir, 'apps', slug);
  if (existsSync(targetDir)) {
    console.error(`Error: destination already exists at ${targetDir}`);
    process.exit(1);
  }

  const name = opts.name?.trim() || toTitle(slug);
  const shortName = (opts['short-name'] || opts.shortName || defaultShortName(name)).trim();
  const theme = opts.theme?.trim();
  const color = opts.color?.trim();

  let imported;
  if (opts.config) {
    if (opts.name || opts['short-name'] || opts.shortName || opts.theme || opts.color) {
      throw new Error('--config already provides brand metadata. Remove individual metadata options.');
    }
    imported = validateConfig(JSON.parse(readFileSync(resolve(opts.config), 'utf8')));
    if (imported.venue.tenantSlug !== slug) throw new Error('--slug must match the imported tenant slug.');
  }

  mkdirSync(targetDir);

  cpSync(starterDir, targetDir, {
    recursive: true,
    filter: (src) => {
      const rel = src.slice(starterDir.length).replace(/^\/+/, '');
      if (!rel) return true;
      const top = rel.split('/')[0];
      return !SKIP_ENTRIES.has(top) && !rel.endsWith('.tsbuildinfo');
    },
  });

  const pkgPath = join(targetDir, 'package.json');
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    pkg.name = `@tampiloka/cafe-${slug}`;
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  }

  const configPath = join(targetDir, 'config', 'cafe.json');
  if (existsSync(configPath)) {
    const config = imported ?? JSON.parse(readFileSync(configPath, 'utf8'));
    if (!imported) {
      config.brand = {
        ...config.brand,
        name,
        shortName,
        ...(color ? { primaryColor: color } : {}),
      };
      if (theme) config.theme = theme;
      config.venue = {
        ...config.venue,
        tenantSlug: slug,
        outletSlug: slug,
        name,
      };
    }
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  }

  console.log(`Created new cafe app at apps/${slug} (@tampiloka/cafe-${slug})`);
  console.log(`Next steps:\n  pnpm install\n  pnpm --filter @tampiloka/cafe-${slug} dev`);
}

main();
