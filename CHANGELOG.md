# Changelog

## 0.2.5

- Remove the `tabby-core` and `tabby-settings` `peerDependencies`. Tabby installs
  plugins with npm's arborist without `legacyPeerDeps`, so those peers were
  installed into the user's plugins folder, pulling a stale Tabby nightly and
  Angular 15 packages and making the next plugin install fail with `ERESOLVE`.
  See [Eugeny/tabby#11525](https://github.com/Eugeny/tabby/issues/11525); do not
  reintroduce peers while the npm `latest` Tabby packages are the stale
  `1.0.231-nightly.0` builds.
- Add the build-only Angular imports as pinned devDependencies
  (`@angular/common`, `@angular/forms`, `@ng-bootstrap/ng-bootstrap`) and drop
  the unused `tabby-terminal` devDependency.
- Add `npm run check:package`, which installs the packed tarball in an empty
  folder and fails on any runtime dependency.
- Commit `package-lock.json` and use `npm ci` in the publish workflow.

## 0.2.4

- Previous release; see the GitHub releases page for details.
