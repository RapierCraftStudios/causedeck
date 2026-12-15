set -e
cd /opt/causedeck/src
TAG=ghcr.io/causedeck/causedeck
for s in web admin; do
  docker image inspect $TAG-$s:sha-8c185beb-orig >/dev/null 2>&1 || docker tag $TAG-$s:sha-8c185beb $TAG-$s:sha-8c185beb-orig
done
APP_URL=$(grep -m1 '^APP_URL=' /etc/causedeck/staging.env | cut -d= -f2-)
ADMIN_URL=$(grep -m1 "^ADMIN_URL=" /etc/causedeck/staging.env | cut -d= -f2-)
echo "=== web $(date +%T)"
docker build -f infra/docker/web.Dockerfile --build-arg APP_URL="$APP_URL" -t $TAG-web:sha-8c185beb . > /opt/causedeck/build-web-uipass.log 2>&1 || { tail -40 /opt/causedeck/build-web-uipass.log; exit 1; }
echo "=== admin $(date +%T)"
docker build -f infra/docker/admin.Dockerfile --build-arg ADMIN_URL="$ADMIN_URL" -t $TAG-admin:sha-8c185beb . > /opt/causedeck/build-admin-uipass.log 2>&1 || { tail -40 /opt/causedeck/build-admin-uipass.log; exit 1; }
echo "=== up $(date +%T)"
cdc up -d --no-build --no-deps --force-recreate web admin 2>&1 | tail -3
sleep 40; docker ps --format '{{.Names}} {{.Status}}' | grep -E 'web|admin'
