import assert from 'node:assert/strict';
import test from 'node:test';
import { getStaffPortalUrl } from './staff-portal.ts';

const production = {
  CAFE_RUNTIME_MODE: 'production',
  DATABASE_URL: 'postgresql://database.example.test/cafe',
  TAMPILOKA_IDENTITY_URL: 'https://auth.tampiloka.site',
  TAMPILOKA_ORG_ID: 'test-org',
  TAMPILOKA_SERVICE_INSTANCE_ID: 'test-cafe',
  TAMPILOKA_OUTLET_ID: 'test-outlet',
  TAMPILOKA_INTROSPECTION_API_KEY: 'fixture-only',
};

test('uses the matching official Portal or a server-configured HTTPS origin', () => {
  assert.equal(getStaffPortalUrl(production), 'https://app.tampiloka.site');
  assert.equal(getStaffPortalUrl({ ...production, TAMPILOKA_IDENTITY_URL: 'https://auth-staging.tampiloka.site/' }), 'https://app-staging.tampiloka.site');
  assert.equal(getStaffPortalUrl({ ...production, TAMPILOKA_PORTAL_ORIGIN: 'https://portal.example.test/' }), 'https://portal.example.test');
});

test('requires production configuration and never guesses an origin for an unknown issuer', () => {
  for (const overrides of [
    { CAFE_DEMO_DB: '1' }, { CAFE_RUNTIME_MODE: undefined }, { DATABASE_URL: undefined },
    { TAMPILOKA_ORG_ID: undefined }, { TAMPILOKA_OUTLET_ID: undefined },
    { TAMPILOKA_SERVICE_INSTANCE_ID: undefined }, { TAMPILOKA_INTROSPECTION_API_KEY: undefined },
    { TAMPILOKA_IDENTITY_URL: 'https://auth.example.test' },
  ]) assert.equal(getStaffPortalUrl({ ...production, ...overrides }), null);
});

test('rejects configured destinations containing paths, credentials, query, fragments or non-HTTPS schemes', () => {
  for (const destination of [
    'https://portal.example.test/cashier', 'https://portal.example.test/?next=evil',
    'https://portal.example.test/#cashier', 'https://fixture@portal.example.test',
    '//portal.example.test', 'http://portal.example.test',
  ]) assert.equal(getStaffPortalUrl({ ...production, TAMPILOKA_PORTAL_ORIGIN: destination }), null);
});
