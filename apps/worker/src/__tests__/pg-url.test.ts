import { describe, expect, it } from 'vitest';

import { pgConnectionString } from '../pg-url.ts';

describe('pgConnectionString', () => {
  it.each(['require', 'prefer', 'verify-ca'])('rewrites sslmode=%s to no-verify', (mode) => {
    const out = new URL(pgConnectionString(`postgres://u:p@postgres:5432/db?sslmode=${mode}`));
    expect(out.searchParams.get('sslmode')).toBe('no-verify');
    expect(out.username).toBe('u');
    expect(out.host).toBe('postgres:5432');
  });

  it('keeps other parameters', () => {
    const out = new URL(
      pgConnectionString('postgres://u:p@h/db?application_name=x&sslmode=require'),
    );
    expect(out.searchParams.get('application_name')).toBe('x');
  });

  it.each([
    'postgres://u:p@h:5432/db',
    'postgres://u:p@h:5432/db?sslmode=disable',
    'postgres://u:p@h:5432/db?sslmode=no-verify',
    'postgres://u:p@h:5432/db?sslmode=verify-full&sslrootcert=/ca.pem',
    'postgres://u:p@h:5432/db?sslmode=require&sslrootcert=/ca.pem',
  ])('leaves %s unchanged', (url) => {
    expect(pgConnectionString(url)).toBe(url);
  });
});
