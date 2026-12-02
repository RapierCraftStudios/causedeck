/**
 * The redaction ruleset version (#892, D-053). Bump it whenever a rule changes what is redacted:
 * the `system.corpus.redact` job then re-redacts every judgment recorded at an older version from
 * the stored raw text, without re-fetching.
 *
 * 2 (#1188): matrimonial is detected from the title and the head of the first page only, not from a
 * mention anywhere in the body.
 *
 * 3 (#1227): title parties are masked for every judgment, names without a role cue are swept, and
 * counsel on appearance lines ("Advs.") are kept.
 *
 * 4 (#1227): real layouts: appearance-line name lists, witness tags and "@" aliases, caps title
 * parties, role-dash names, statutes, courts and officers named in headers are kept or masked.
 */
export const REDACTION_VERSION = 4;
