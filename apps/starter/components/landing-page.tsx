'use client';

import Link from 'next/link';
import { Clock, MapPin, Phone, Sparkles } from 'lucide-react';
import { useCafeLanguage } from '@tampiloka/cafe-core/lib/language';

export interface FeaturedMenuItem {
  id: string;
  name: string;
  description: string;
  categoryName: string;
  photo: string | null;
  priceIdr: number;
}

export interface CafeLandingProps {
  brand: {
    name: string;
    shortName: string;
    description: string;
  };
  venue: {
    tenantSlug: string;
    outletSlug: string;
    name: string;
    address: string;
    phone: string;
  };
  info: {
    openHoursText: string;
    facilitiesText: string;
    availabilityNote: string;
  };
  featuredItems: FeaturedMenuItem[];
  totalMenuCount: number;
  hasStaffPortal: boolean;
}

function formatRupiah(amount: number): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function CafeLandingPage({
  brand,
  venue,
  info,
  featuredItems,
  totalMenuCount,
  hasStaffPortal,
}: CafeLandingProps) {
  const { t } = useCafeLanguage();
  const staffHref = `/staff/${venue.tenantSlug}/${venue.outletSlug}`;
  const facilities = info.facilitiesText
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--foreground)]">
      <a href="#main-content" className="skip-link">
        {t('Langsung ke konten utama', 'Skip to main content')}
      </a>

      <header className="border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link
            href="/"
            className="inline-flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] focus-visible:outline-none"
          >
            <span
              className="brand-mark inline-flex items-center justify-center bg-[var(--primary)] font-heading font-bold text-[var(--primary-foreground)]"
              aria-hidden="true"
            >
              {brand.shortName}
            </span>
            <span className="font-heading text-lg font-bold tracking-tight text-[var(--foreground)]">
              {brand.name}
            </span>
          </Link>

          <nav aria-label={t('Navigasi utama', 'Primary navigation')} className="flex flex-wrap items-center gap-2">
            <Link
              href="/menu"
              className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-[var(--primary)] px-4 py-2 text-sm font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)]"
            >
              {t('Lihat Menu', 'View Menu')}
            </Link>
            {hasStaffPortal && (
              <Link
                href={staffHref}
                className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2 text-sm font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--surface-muted)]"
              >
                {t('Ruang Staf', 'Staff Workspace')}
              </Link>
            )}
          </nav>
        </div>
      </header>

      <main id="main-content" className="mx-auto flex max-w-5xl flex-col gap-10 px-4 py-8 sm:px-6 sm:py-12">
        <section
          aria-labelledby="hero-heading"
          className="rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-10"
          style={{ boxShadow: 'var(--shadow-soft)' }}
        >
          <div className="max-w-2xl space-y-5">
            <div className="inline-flex items-center gap-2 rounded-[var(--radius-control)] bg-[var(--accent-surface)] px-3 py-1.5 text-sm font-medium text-[var(--primary-ink)]">
              <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('Buka setiap hari', 'Open daily')}: {info.openHoursText}</span>
            </div>

            <h1
              id="hero-heading"
              className="font-heading text-3xl font-bold tracking-tight text-[var(--foreground)] sm:text-4xl"
            >
              {brand.name}
            </h1>

            <p className="text-base leading-relaxed text-[var(--muted-foreground)] sm:text-lg">
              {brand.description}
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Link
                href="/menu"
                className="inline-flex min-h-12 items-center justify-center rounded-[var(--radius-control)] bg-[var(--primary)] px-6 py-3 text-base font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)]"
              >
                {t('Pesan dari Menu', 'Order from Menu')}
              </Link>
              {hasStaffPortal && (
                <Link
                  href={staffHref}
                  className="inline-flex min-h-12 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface)] px-5 py-3 text-base font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--surface-muted)]"
                >
                  {t('Masuk Ruang Staf', 'Open Staff Workspace')}
                </Link>
              )}
            </div>
          </div>
        </section>

        <section aria-labelledby="featured-menu-heading" className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-1">
              <h2
                id="featured-menu-heading"
                className="font-heading text-2xl font-bold tracking-tight text-[var(--foreground)]"
              >
                {t('Sajian Pilihan', 'Signature Menu')}
              </h2>
              <p className="text-sm text-[var(--muted-foreground)]">
                {t(
                  `Menampilkan ${featuredItems.length} dari ${totalMenuCount} menu yang tersedia hari ini.`,
                  `Showing ${featuredItems.length} of ${totalMenuCount} items available today.`
                )}
              </p>
            </div>
            <Link
              href="/menu"
              className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2 text-sm font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--surface-muted)]"
            >
              {t('Jelajahi Semua Menu', 'Explore Full Menu')}
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {featuredItems.map((item) => (
              <article
                key={item.id}
                className="flex flex-col overflow-hidden rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)]"
              >
                {item.photo && (
                  <div className="aspect-[16/10] w-full overflow-hidden bg-[var(--surface-muted)]">
                    <img
                      src={item.photo}
                      alt={item.name}
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  </div>
                )}
                <div className="flex flex-1 flex-col gap-2 p-4">
                  <span className="text-xs font-medium text-[var(--primary-ink)]">
                    {item.categoryName}
                  </span>
                  <h3 className="font-heading text-base font-bold leading-snug text-[var(--foreground)]">
                    {item.name}
                  </h3>
                  <p className="flex-1 text-sm leading-relaxed text-[var(--muted-foreground)]">
                    {item.description}
                  </p>
                  <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                    <span className="tabular-nums text-base font-bold text-[var(--foreground)]">
                      {formatRupiah(item.priceIdr)}
                    </span>
                    <Link
                      href="/menu"
                      className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-[var(--accent-surface)] px-3.5 py-2 text-sm font-semibold text-[var(--primary-ink)] transition-colors hover:bg-[var(--surface-muted)]"
                    >
                      {t('Pesan', 'Order')}
                    </Link>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section
          aria-labelledby="visit-heading"
          className="grid grid-cols-1 gap-4 rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] p-6 md:grid-cols-2"
        >
          <div className="space-y-4">
            <h2
              id="visit-heading"
              className="font-heading text-2xl font-bold tracking-tight text-[var(--foreground)]"
            >
              {t('Kunjungi Kami', 'Visit Us')}
            </h2>

            <dl className="space-y-3 text-sm">
              <div className="flex items-start gap-3">
                <Clock className="mt-0.5 h-5 w-5 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" />
                <div>
                  <dt className="font-semibold text-[var(--foreground)]">
                    {t('Jam Operasional', 'Opening Hours')}
                  </dt>
                  <dd className="text-[var(--muted-foreground)]">{info.openHoursText}</dd>
                </div>
              </div>

              {venue.address && (
                <div className="flex items-start gap-3">
                  <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" />
                  <div>
                    <dt className="font-semibold text-[var(--foreground)]">
                      {t('Lokasi', 'Location')}
                    </dt>
                    <dd className="text-[var(--muted-foreground)]">{venue.address}</dd>
                  </div>
                </div>
              )}

              {venue.phone && (
                <div className="flex items-start gap-3">
                  <Phone className="mt-0.5 h-5 w-5 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" />
                  <div>
                    <dt className="font-semibold text-[var(--foreground)]">
                      {t('Kontak', 'Contact')}
                    </dt>
                    <dd className="text-[var(--muted-foreground)]">{venue.phone}</dd>
                  </div>
                </div>
              )}
            </dl>
          </div>

          <div className="flex flex-col justify-between gap-4 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] p-5">
            <div className="space-y-3">
              <div className="flex items-center gap-2 font-heading text-base font-bold text-[var(--foreground)]">
                <Sparkles className="h-4 w-4 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" />
                <h3>{t('Fasilitas Kedai', 'Venue Facilities')}</h3>
              </div>
              {facilities.length > 0 && (
                <ul className="flex flex-wrap gap-2">
                  {facilities.map((facility) => (
                    <li
                      key={facility}
                      className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)]"
                    >
                      {facility}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {info.availabilityNote && (
              <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
                {info.availabilityNote}
              </p>
            )}
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-6 text-sm text-[var(--muted-foreground)] sm:px-6">
          <p className="font-medium text-[var(--foreground)]">
            {brand.name}
            {venue.address ? ` · ${venue.address}` : ''}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/menu"
              className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-[var(--foreground)] hover:bg-[var(--surface-muted)]"
            >
              {t('Menu & Pesan', 'Menu & Order')}
            </Link>
            {hasStaffPortal && (
              <Link
                href={staffHref}
                className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-[var(--foreground)] hover:bg-[var(--surface-muted)]"
              >
                {t('Ruang Staf', 'Staff Workspace')}
              </Link>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
