#!/usr/bin/env bash
set -euo pipefail
root=$(git rev-parse --show-toplevel)
work=$(mktemp -d "${TMPDIR:-/tmp}/attendance-transport.XXXXXX")
pg="attendance-pg-$RANDOM-$$"
s3="attendance-s3-$RANDOM-$$"
cleanup() { docker rm -f "$pg" "$s3" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
password=$(openssl rand -hex 16)
secret=$(openssl rand -hex 24)
cat > "$work/s3.json" <<CONFIG
{"identities":[{"name":"attendance-test","credentials":[{"accessKey":"attendance-test-key","secretKey":"$secret"}],"actions":["Admin","Read","Write","List","Tagging"]}]}
CONFIG
chmod 644 "$work/s3.json"
docker run -d --name "$pg" --memory=512m --cpus=1 -e POSTGRES_PASSWORD="$password" -p 127.0.0.1:25439:5432 postgres:17-alpine >/dev/null
docker run -d --name "$s3" --memory=512m --cpus=1 -p 127.0.0.1:28333:8333 -v "$work/s3.json:/etc/seaweedfs/s3.json:ro" chrislusf/seaweedfs:3.80 server -ip=127.0.0.1 -ip.bind=0.0.0.0 -dir=/tmp -volume.max=2 -master.volumeSizeLimitMB=32 -s3 -s3.config=/etc/seaweedfs/s3.json >/dev/null
export ATTENDANCE_TEST_DATABASE_URL="postgresql://postgres:$password@127.0.0.1:25439/postgres"
export ATTENDANCE_TEST_S3_ENDPOINT=http://127.0.0.1:28333 ATTENDANCE_TEST_S3_BUCKET=attendance-test-bucket ATTENDANCE_TEST_S3_REGION=us-east-1 ATTENDANCE_TEST_S3_ACCESS_KEY=attendance-test-key ATTENDANCE_TEST_S3_SECRET_KEY="$secret"
for i in {1..30}; do docker exec "$pg" pg_isready -U postgres >/dev/null 2>&1 && curl -s -o /dev/null "$ATTENDANCE_TEST_S3_ENDPOINT" && break; sleep 1; done
printf 'user = "%s:%s"\n' "$ATTENDANCE_TEST_S3_ACCESS_KEY" "$ATTENDANCE_TEST_S3_SECRET_KEY" |
  curl --config - --aws-sigv4 "aws:amz:$ATTENDANCE_TEST_S3_REGION:s3" --fail --silent --show-error \
    -X PUT "$ATTENDANCE_TEST_S3_ENDPOINT/$ATTENDANCE_TEST_S3_BUCKET" > /dev/null
cd "$root"
pnpm --filter @tampiloka/cafe-core exec node --experimental-strip-types --test --test-concurrency=1 src/plugins/attendance/engine.integration.test.ts
