export function getStaffPortalUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.CAFE_RUNTIME_MODE !== 'production' || env.CAFE_DEMO_DB === '1' ||
      !env.TAMPILOKA_IDENTITY_URL?.trim() || !env.TAMPILOKA_ORG_ID?.trim() ||
      !env.TAMPILOKA_SERVICE_INSTANCE_ID?.trim() || !env.TAMPILOKA_OUTLET_ID?.trim() ||
      !env.TAMPILOKA_INTROSPECTION_API_KEY?.trim() ||
      !(env.DATABASE_URL?.trim() || env.TURSO_DATABASE_URL?.trim())) return null;

  const issuer = env.TAMPILOKA_IDENTITY_URL.trim().replace(/\/$/, '');
  const configured = env.TAMPILOKA_PORTAL_ORIGIN?.trim();
  const destination = configured || (
    issuer === 'https://auth.tampiloka.site' ? 'https://app.tampiloka.site' :
    issuer === 'https://auth-staging.tampiloka.site' ? 'https://app-staging.tampiloka.site' : ''
  );
  try {
    const portal = new URL(destination);
    if (portal.protocol !== 'https:' || (destination !== portal.origin && destination !== portal.origin + '/')) return null;
    return portal.origin;
  } catch {
    return null;
  }
}
