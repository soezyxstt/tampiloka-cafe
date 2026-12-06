import { WorkerEntrypoint } from 'cloudflare:workers';
import { cafeBackend } from './index.ts';

export class CafeBackend extends WorkerEntrypoint {
  fetch(request) {
    return cafeBackend.fetch(request, this.env);
  }
}

// HTTP routes always reach the default entrypoint, even if a route is added later.
export default {
  fetch() {
    return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
  },
};
