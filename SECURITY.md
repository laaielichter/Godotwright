# Security

## Report a vulnerability

Report it privately through
[GitHub security advisories](https://github.com/laaielichter/Godotwright/security/advisories/new).
Please do not open a public issue for it. A fix for a confirmed problem goes out in a new release on npm.

Only the latest release is supported.

## What Godotwright does on your machine

- It reads Godot projects. `check`, `test`, `play` and `screenshot` run Godot headless on them, which runs the
  project's own scripts: treat projects from people you do not trust like any other code you run.
- The MCP tools only write inside the project. `rename`, `scene`, `project` and `migrate` show the change first and
  write only with `write: true`; `model build` writes the `.glb` you name.
- The optional addons listen on 127.0.0.1 only, with a random token that changes every start: the editor bridge in
  the editor, and the live link (`godotwright live install`) in a game run from the editor or a debug build started
  with `--godotwright-live`. The live link's token is in `.godot/godotwright/live/<pid>.json`, readable by your user
  only (on Windows the file has the folder's permissions). Anyone who runs code as your user can read it and drive the
  game, as they could anyway. The link has no `eval`, `call` runs only the methods listed in the project setting
  `godotwright/live/callable`, and a release export never starts it. Set `GODOTWRIGHT_LIVE=0` to keep it off.
- Nothing leaves your machine unless you turn on opt-in sharing; see [PRIVACY.md](PRIVACY.md).

## How releases are made

- npm releases are published by GitHub Actions with
  [trusted publishing](https://docs.npmjs.com/trusted-publishers) and carry a
  [provenance statement](https://docs.npmjs.com/generating-provenance-statements), so you can check that a version
  was built from this repository: `npm audit signatures`.
- Every GitHub Action the workflows use is pinned to a commit, and checkouts do not keep git credentials.
- CodeQL scans the code and the workflows; Dependabot proposes dependency updates every week.
