# Spotlight production releases

The GitHub `production` branch is the only source for releases. Merge changes there before deploying. Do not publish directly from a local branch, a Git bundle, or an old Docker tag.

The systemd timer invokes the same guarded Python entry point as manual promotion. It reads the exact GitHub branch tip, checks that the live revision appears in that history and is its ancestor, and validates the commit again before cutover. An older, divergent, missing or unrecognized revision fails closed; the running container remains untouched. New images record the full Git revision in their OCI label. The release keeps the production mounts and runtime configuration, takes a verified database backup, and restores only the immediately preceding container if promotion fails its health checks.

On the production host:

```sh
python3 /srv/apps/spotlight-planner/deploy-release.py --check
journalctl -u spotlight-autodeploy.service -n 30
```

If blocked by divergent history, merge the live revision into GitHub `production` and resolve the conflicts there. If an application change must be undone, review and push a new revert commit; do not move the branch backwards or bypass the guard. A failed build is not retried automatically against the same live container; fix it with a new commit or use `--promote` to retry the same eligible tip.

The host reads the installed scripts under `/srv/apps/spotlight-planner`. Install both release scripts from a verified `production` checkout under the shared deployment lock when updating the host tooling itself. Pushing a tooling change alone does not replace the installed scripts.

Run the release-policy regression checks with `python -B -m unittest discover -s tests -p test_deploy_release.py`.
