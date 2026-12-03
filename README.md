# Tampiloka Cafe

Monorepo untuk aplikasi web **cafe & resto** berbasis **satu source of truth** (`@tampiloka/cafe-core`), sementara setiap cafe memiliki **landing page custom, konfigurasi brand, data menu, database, dan domain sendiri** (misalnya `gulapadi.com`, `kopisenja.id`).

Demo publik juga berada di repo yang sama (`apps/demo`) agar tampilan dan perilaku demo selalu sinkron dengan produk asli yang diterima klien.

## Arsitektur

```text
tampiloka-cafe/
  packages/
    cafe-core/        # 1 source of truth: Menu, Ordering, POS, Dapur, Meja, Attendance, DB, API, routes
    ui-core/          # Primitif UI & toolbar demo
    storage/          # Adapter database & object storage (PostgreSQL, Turso, D1, S3, UploadThing)
  apps/
    demo/             # Showcase demo publik (Vite + Cloudflare Pages -> cafe.tampiloka.site)
    starter/          # Aplikasi Next.js referensi klien (landing page custom + wrapper route tipis)
    <nama-cafe>/      # Aplikasi klien lain hasil scaffold dari apps/starter
  scripts/
    new-cafe.mjs      # Generator app cafe baru di apps/<slug>
```

### Cara kerjanya
- **1 Source of Truth (`@tampiloka/cafe-core`):** Seluruh UI operasional (Menu pelanggan, QR meja, Order, Kasir/POS, Dapur, Manajemen Meja, Attendance), aturan domain, schema database, dan API handler tinggal di `packages/cafe-core`. Perbaikan bug atau fitur baru cukup dilakukan di sini, lalu di-deploy ulang ke app yang relevan.
- **Kustomisasi penuh per cafe (`apps/<slug>`):** Setiap app klien adalah proyek Next.js tipis yang memiliki:
  - `app/page.tsx` — Landing page custom 100% milik cafe tersebut.
  - `config/cafe.json` — Nama brand, slug, warna utama, tema komponen (`boxy`, `rounded`, `editorial`, `playful`, `airy`), zona waktu, dan modul aktif.
  - `content/menu.json` & `content/tables.json` — Data menu & meja klien.
  - `public/` — Logo dan foto menu klien.
  - `next.config.ts` — Cukup memanggil `createCafeNextConfig(import.meta.dirname)` dari `@tampiloka/cafe-core/next-config` agar core otomatis membaca `config/` dan `content/` milik app klien tersebut.
  - Route `/menu`, `/t/[tenantSlug]/[outletSlug]/m/[tableToken]`, `/staff/[tenantSlug]/[outletSlug]`, dan `/api/*` hanya berupa wrapper tipis yang re-export dari `@tampiloka/cafe-core/routes/*`.

## Prasyarat

- **Node.js** `>= 22.12.0`
- **pnpm** `10.28.2`

```bash
pnpm install
```

## Menambah Cafe Baru

Buat app klien baru di `apps/<slug>` dari `apps/starter`:

```bash
pnpm new-cafe --slug gulapadi --name "Gula Padi" --short-name GP --theme editorial --color "#8C3B24"
pnpm install
pnpm --filter @tampiloka/cafe-gulapadi dev
```

Setelah di-scaffold, sesuaikan milik klien di `apps/gulapadi/`:
1. Ubah desain landing page di `app/page.tsx` dan `components/landing-page.tsx`.
2. Lengkapi identitas, tema, dan modul di `config/cafe.json`.
3. Isi menu dan daftar meja di `content/menu.json` dan `content/tables.json`, lalu taruh logo/foto di `public/`.
4. Deploy `apps/gulapadi` ke hosting pilihan Anda dan hubungkan ke domain klien (mis. `gulapadi.com`).

## Demo Publik (`apps/demo`)

Demo interaktif untuk calon klien langsung mengonsumsi `@tampiloka/cafe-core` melalui Vite dan dideploy ke Cloudflare Pages (`tampiloka-cafe-demos`).

### Deploy otomatis lewat GitHub Actions (direkomendasikan)
Workflow `.github/workflows/deploy-demo.yml` otomatis mem-build dan men-deploy `apps/demo` ke Cloudflare Pages setiap ada perubahan di `apps/demo/**` atau `packages/**` pada branch `main` (dan bisa dijalankan manual lewat tab **Actions -> Deploy Cafe Demo -> Run workflow**).

Tambahkan dua secret berikut di **Settings -> Secrets and variables -> Actions** repo ini:
- `CLOUDFLARE_API_TOKEN` (izin Cloudflare Pages Edit)
- `CLOUDFLARE_ACCOUNT_ID`

### Deploy manual dari lokal
```bash
pnpm dev:demo
pnpm build:demo
pnpm --filter @tampiloka/cafe-demo deploy
```

## Database Turso per Cafe

`@tampiloka/cafe-core` dan `@tampiloka/storage` sudah mendukung **Turso (libSQL)** untuk skema relasional per cafe:
1. Salin `apps/<slug>/.env.example` menjadi `apps/<slug>/.env.local`, lalu isi:
   ```env
   DATABASE_PROVIDER=turso
   TURSO_DATABASE_URL=libsql://<nama-db>.turso.io
   TURSO_AUTH_TOKEN=<token>
   ```
2. Untuk inisialisasi schema dan impor katalog awal pada database Turso kosong, gunakan perintah di `@tampiloka/cafe-core`:
   - `pnpm --filter @tampiloka/cafe-core db:migrate:sqlite`
   - `pnpm --filter @tampiloka/cafe-core db:seed:sqlite`

> Catatan: Untuk transaksi produksi (ordering, POS, pembayaran), pastikan autentikasi staf/pelanggan di server dan payment adapter sudah terpasang. Detail lengkap ada di `packages/cafe-core/docs/runtime.md`.

## Perintah Utama

| Perintah | Fungsi |
| --- | --- |
| `pnpm install` | Install dan link seluruh workspace (`packages/*` dan `apps/*`) |
| `pnpm dev:starter` | Jalankan app referensi Next.js (`apps/starter`) |
| `pnpm build:starter` | Build produksi `apps/starter` |
| `pnpm dev:demo` | Jalankan showcase demo publik (`apps/demo`) |
| `pnpm build:demo` | Build showcase demo publik ke `apps/demo/dist` |
| `pnpm new-cafe --slug <slug> ...` | Scaffold app cafe baru di `apps/<slug>` |
| `pnpm typecheck` | Typecheck seluruh workspace |
| `pnpm test:core` | Jalankan unit test `@tampiloka/cafe-core` |

## Catatan Runtime & Go-Live

- **Mode katalog baca-saja (`modules: ["catalog"]`):** Dapat langsung dipakai produksi dari `content/menu.json` dan `content/tables.json` tanpa database atau login staf.
- **Mode transaksional (Ordering, POS, Dapur, Pembayaran):** Saat ini membutuhkan `CAFE_DEMO_DB=1` (PGlite lokal) untuk demonstrasi. Sebelum menerima transaksi dan pembayaran sungguhan, siapkan autentikasi sesi staf/pelanggan di server, database produksi, dan adapter payment gateway dengan verifikasi webhook. Detail teknis lengkap tersedia di `packages/cafe-core/docs/runtime.md`.

## Hubungkan backend POS staging ke CLI klien

Gunakan build Node.js milik app klien (`pnpm --filter @tampiloka/cafe-<slug> build`
dan `pnpm --filter @tampiloka/cafe-<slug> exec next start`) di origin HTTPS staging.
Deploy CLI dapat memeriksa backend melalui `GET /api/v1/deployment`. Endpoint ini
memeriksa mode runtime, konfigurasi Identity, koneksi PostgreSQL/Turso, serta
ID tenant dan outlet yang dipakai transaksi, serta fingerprint konfigurasi klien yang telah dibangun. Gunakan database staging tersendiri dan
auth-scope Audience Identity. Token profil landing tidak dapat mengakses POS.

Konfigurasikan `CAFE_RUNTIME_MODE=production`, `CAFE_DEMO_DB=0`,
`TAMPILOKA_PROJECT_ID`, `TAMPILOKA_IDENTITY_URL`, `TAMPILOKA_ORG_ID`,
`TAMPILOKA_SERVICE_INSTANCE_ID`, `TAMPILOKA_OUTLET_ID` serta
`TAMPILOKA_INTROSPECTION_API_KEY` via konfigurasi runtime Infisical Tampiloka.
Catat ID nonrahasia dari preflight CLI sebelum menyiapkan backend. Standard
audience adalah origin Identity. Tetapkan `TAMPILOKA_AUTH_AUDIENCE` hanya bila
Identity Anda menerbitkan token untuk audience POS khusus.

Halaman `/staff/<tenant>/<outlet>` pada runtime produksi menautkan kasir ke
Portal yang sama dengan situs landing. Issuer Identity resmi memilih Portal
produksi atau staging yang sesuai. Untuk Portal pada domain lain, atur
`TAMPILOKA_PORTAL_ORIGIN` ke origin HTTPS yang sama dengan tautan pada landing.
Portal memakai akses outlet yang diberikan oleh Identity setelah staf masuk.

Untuk memakai metadata dan modul dari proyek hasil `tampiloka new-cafe`, jalankan
`pnpm new-cafe --slug <slug> --config <folder-proyek>/config/cafe.json` di repo ini.

### Backend POS Workers untuk staging

CLI Tampiloka dapat membangun `apps/starter/worker/index.ts` dari commit Cafe
melalui `--cafe-runtime workers`. Jalur ini menggunakan Turso lewat HTTPS dan
bucket R2 privat lewat API S3, dengan koneksi dari Worker landing melalui
`CAFE_BACKEND`. CLI menyiapkan katalog dan memverifikasi marker proyek,
organisasi, layanan, outlet, dan skema sebelum menerbitkan Worker. Endpoint
`/api/v1/deployment` memeriksa marker yang sama dan melaporkan rilis yang
ditanam saat build.

Kasir menggunakan Portal Tampiloka dan API snapshot staf yang sama. Rute
`/menu` dan rute QR meja menyajikan katalog baca-saja. Attendance masih
memerlukan jalur PostgreSQL. Webhook pembayaran tetap mengikuti status
adapter pembayaran Cafe.

Periksa ukuran bundle secara lokal dengan Wrangler dari lockfile Cafe.

```sh
WRANGLER_SEND_METRICS=false pnpm --filter @tampiloka/cafe-core exec wrangler deploy \
  --config ../../apps/starter/wrangler.pos.jsonc --minify --dry-run
```
