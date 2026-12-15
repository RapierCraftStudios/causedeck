set -e
cd /opt/causedeck/src-copilot
TAG=ghcr.io/causedeck/causedeck
APP_URL=$(grep -m1 '^APP_URL=' /etc/causedeck/staging.env | cut -d= -f2-)
ADMIN_URL=$(grep -m1 '^ADMIN_URL=' /etc/causedeck/staging.env | cut -d= -f2-)
echo "web $(date +%T)"; docker build --network host -f infra/docker/web.Dockerfile --build-arg BUILD_NODE_OPTIONS=--max-old-space-size=6144 --build-arg APP_URL="$APP_URL" -t $TAG-web:sha-8c185beb . > /opt/causedeck/build-web-copilot.log 2>&1
echo "admin $(date +%T)"; docker build --network host -f infra/docker/admin.Dockerfile --build-arg BUILD_NODE_OPTIONS=--max-old-space-size=6144 --build-arg ADMIN_URL="$ADMIN_URL" -t $TAG-admin:sha-8c185beb . > /opt/causedeck/build-admin-copilot.log 2>&1
echo "worker $(date +%T)"; docker build --network host -f infra/docker/worker.Dockerfile -t $TAG-worker:sha-8c185beb . > /opt/causedeck/build-worker-copilot.log 2>&1
echo "DONE $(date +%T)"
