import { getAttendanceRuntime } from '../../src/plugins/attendance/accessor';
import { createAttendanceRetentionRoute } from '../../src/plugins/attendance/route-handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = createAttendanceRetentionRoute(getAttendanceRuntime, () => process.env.ATTENDANCE_RETENTION_TOKEN);
