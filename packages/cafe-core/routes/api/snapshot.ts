import type { NextRequest } from 'next/server';
import { handleSnapshotGet, handleSnapshotPost } from '../../src/http/snapshot-handler';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handleSnapshotGet(req);
}

export async function POST(req: NextRequest) {
  return handleSnapshotPost(req);
}
