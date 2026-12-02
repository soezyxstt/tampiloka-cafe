import { notFound } from 'next/navigation';
import { KafeWorkspace } from '../../components/cafe/kafe-workspace';
import { SetupRequired } from '../../components/cafe/setup-required';
import { AttendanceLink } from '../../components/attendance/attendance-link';
import { cafeConfig, hasStaffModules } from '../../src/config/cafe';
import { getStaffPortalUrl } from '../../src/config/staff-portal';

export const dynamic = 'force-dynamic';

export default async function StaffOutletPage({ params }: { params: Promise<{ tenantSlug: string; outletSlug: string }> }) {
  const { tenantSlug, outletSlug } = await params;
  if (!hasStaffModules() || tenantSlug !== cafeConfig.venue.tenantSlug || outletSlug !== cafeConfig.venue.outletSlug) notFound();
  if (process.env.CAFE_DEMO_DB !== '1') {
    const portal = getStaffPortalUrl();
    return <>
      <AttendanceLink tenant={tenantSlug} outlet={outletSlug} />
      {portal ? <main className="mx-auto max-w-lg px-4 py-10">
        <h1 className="mb-3 text-2xl font-semibold">{cafeConfig.venue.name}</h1>
        <p className="mb-4">Masuk ke Portal Tampiloka, lalu pilih outlet ini dari daftar yang tersedia untuk akun Anda.</p>
        <a className="underline" href={portal} referrerPolicy="no-referrer">Buka kasir di Portal Tampiloka</a>
      </main> : <SetupRequired />}
    </>;
  }
  const { getFullApplicationSnapshot, getSurfaceSnapshot } = await import('../../src/db/service');
  const snapshot = getSurfaceSnapshot(await getFullApplicationSnapshot(outletSlug), 'staff');
  return <><AttendanceLink tenant={tenantSlug} outlet={outletSlug} /><KafeWorkspace initialSnapshot={snapshot} initialView="staf" /></>;
}
