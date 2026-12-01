// node-postgres (`pg`, used by pg-boss) reads `sslmode=require` as `verify-full`, while the app's
// own client (postgres.js) treats it as "encrypt, do not verify". Our Postgres uses a self-signed
// certificate on the private network, so pg-boss gets the equivalent `no-verify` (#1161).

/** `sslmode` values `pg` would verify the certificate for; mapped to `no-verify`. */
const VERIFYING_MODES = new Set(['require', 'prefer', 'verify-ca']);

export function pgConnectionString(url: string): string {
  const parsed = new URL(url);
  const mode = parsed.searchParams.get('sslmode');
  if (mode === null || !VERIFYING_MODES.has(mode) || parsed.searchParams.has('sslrootcert')) {
    return url;
  }
  parsed.searchParams.set('sslmode', 'no-verify');
  return parsed.toString();
}
