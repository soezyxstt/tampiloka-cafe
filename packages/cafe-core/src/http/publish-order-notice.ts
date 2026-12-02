import { getIdentityConfigFromEnv } from '../auth/tampiloka-identity.ts';

export async function publishOrderNotice(orderId: string): Promise<void> {
  const credential = process.env.TAMPILOKA_PUSH_PUBLISHER_CREDENTIAL;
  if (!credential) return;
  const config = getIdentityConfigFromEnv();
  if (!config?.coreOutletId || !config.serviceInstanceId) {
    console.error('ORDER_NOTICE_SCOPE_NOT_CONFIGURED');
    return;
  }
  try {
    const endpoint = new URL('/v1/native/orders', config.identityBaseUrl);
    if (endpoint.protocol !== 'https:' && !(
      process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(endpoint.hostname)
    )) throw new Error('ORDER_NOTICE_ORIGIN_INVALID');
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3_000),
      headers: {
        'content-type': 'application/json',
        'x-tampiloka-push-key': credential,
      },
      body: JSON.stringify({
        orgId: config.organizationId, outletId: config.coreOutletId, serviceId: config.serviceInstanceId, orderId,
      }),
    });
    if (response.status !== 202) console.error('ORDER_NOTICE_NOT_QUEUED', response.status);
  } catch {
    // The order has already committed. Surface delivery failure independently of payment and order state.
    console.error('ORDER_NOTICE_UNAVAILABLE');
  }
}
