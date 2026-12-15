# Legion local-only CauseDeck files: backup before removal (2026-12-15)

The owner decided on 2026-12-15 that CauseDeck lives on GitHub only, so its local footprint on the Legion host is being removed. Every file here existed only on Legion: neither its content nor any version of it is in this repository's history. They are kept as a snapshot and are not meant to be merged.

- `legion-opt-causedeck/`: from `/opt/causedeck` in the `causedeck` WSL distro (unpacked source trees `src`, `src-copilot` and `src-orig-8c185beb`, plus `embed/`). Only the files that differ from GitHub are included.
- `legion-root/`: helper scripts from `/root` in the same distro.
- `win-causedeck-main/`: untracked files in `C:\Users\ItsMr\Documents\Projects\causedeck` (branch `staging` @ 8c185beb).
- `win-lean-1107/`: modified `.forge-lean` files in worktree `.claude/worktrees/lean-1107` (branch `feat/issue-1107-lean` @ 55808b2d).

Left out on purpose, because they contain credentials or personal data:
- `compose.legion.yml` variants (local DB password);
- `/etc/causedeck/staging.env*`;
- `/opt/causedeck/run/walg.key*`;
- `/opt/causedeck/eval/` (judgment PII evaluation data);
- build logs.
