"""Release only the current GitHub production tip, and only forward from the live revision.

Run on the server as root at /srv/apps/spotlight-planner/deploy-release.py:
  python3 deploy-release.py --check    # verify policy without a build or swap
  python3 deploy-release.py            # build and smoke-test in isolation
  python3 deploy-release.py --promote  # also promote after rechecking the branch and live
The systemd timer uses --auto. An optional ref pins the expected full production SHA.
"""
import argparse, json, os, re, sqlite3, subprocess, sys, time, urllib.error, urllib.request
from pathlib import Path
from typing import NamedTuple

ROOT = Path('/srv/apps/spotlight-planner')
PRODUCTION_REPO = 'https://github.com/geodevraphael-hub/spotlight-production-system.git'
PRODUCTION_REF = 'refs/heads/production'
LIVE = 'spotlight-planner'
LIVE_PORT = 3100
LOCK = Path('/run/spotlight-autodeploy.lock')
SHA = re.compile(r'[a-f0-9]{40}')
SHA_ID = re.compile(r'[a-f0-9]{64}')
RELEASE_IMAGE = re.compile(r'spotlight-planner:git-([a-f0-9]{12})')
REVISION_LABEL = 'org.opencontainers.image.revision'


class ReleaseBlocked(RuntimeError):
    """No live change may proceed on uncertain or non-forward release provenance."""


class LiveRevision(NamedTuple):
    container_id: str
    revision: str


def run(*args, **kwargs):
    return subprocess.run(args, check=True, text=True, **kwargs)


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True).strip()


def production_tip():
    listing = subprocess.check_output(
        ['git', 'ls-remote', '--exit-code', '--refs', PRODUCTION_REPO, PRODUCTION_REF],
        text=True, timeout=30,
    ).strip().split()
    if len(listing) != 2 or not SHA.fullmatch(listing[0]) or listing[1] != PRODUCTION_REF:
        raise ReleaseBlocked('Could not establish the exact GitHub production revision.')
    return listing[0]


def require_current_tip(candidate):
    actual = production_tip()
    if candidate != actual:
        raise ReleaseBlocked(f'{candidate} is not the current GitHub production tip ({actual}).')


def live_revision():
    fmt = '{{.Id}} {{.Config.Image}} {{index .Config.Labels "' + REVISION_LABEL + '"}}'
    fields = docker('inspect', '--format', fmt, LIVE).split(maxsplit=2)
    image = RELEASE_IMAGE.fullmatch(fields[1]) if len(fields) >= 2 else None
    if not image or not SHA_ID.fullmatch(fields[0]):
        raise ReleaseBlocked('The live container has no recognized Git release identity.')
    prefix = image.group(1)
    full = fields[2] if len(fields) == 3 else ''
    if full in ('', '<no value>'):
        return LiveRevision(fields[0], prefix)  # previously deployed images predate the OCI label
    if not SHA.fullmatch(full) or not full.startswith(prefix):
        raise ReleaseBlocked('The live revision label does not match its release image.')
    return LiveRevision(fields[0], full)


def git_revision(release, ref):
    return subprocess.check_output(
        ['git', '-C', str(release), 'rev-parse', '--verify', f'{ref}^{{commit}}'],
        text=True, stderr=subprocess.DEVNULL, timeout=10,
    ).strip()


def require_forward_release(release, candidate, current):
    if not SHA.fullmatch(candidate) or git_revision(release, 'HEAD') != candidate:
        raise ReleaseBlocked('The release checkout does not match the expected full commit SHA.')
    try:
        live_sha = git_revision(release, current.revision)
    except subprocess.CalledProcessError as exc:
        raise ReleaseBlocked(
            f'Live revision {current.revision} is absent from the GitHub production checkout. '
            'Merge the live history into production before deploying.'
        ) from exc
    result = subprocess.run(
        ['git', '-C', str(release), 'merge-base', '--is-ancestor', live_sha, candidate],
        timeout=15,
    )
    if result.returncode != 0:
        raise ReleaseBlocked(
            f'GitHub production {candidate} does not descend from live {live_sha}; '
            'refusing an older or divergent deployment.'
        )


def healthy(port):
    for _ in range(80):
        try:
            with urllib.request.urlopen(f'http://127.0.0.1:{port}/', timeout=10) as response:
                if response.status == 200 and b'Spotlight OOH' in response.read(): return
        except (OSError, urllib.error.URLError): pass
        time.sleep(2)
    raise RuntimeError('HTTP readiness failed')


def mounts(container):
    # Docker does not keep bind mounts in the order they were passed to `docker run`.
    return sorted((m['Type'], m['Source'], m['Destination'], m['RW']) for m in container['Mounts'])


def checkout(candidate):
    stamp = time.strftime('%Y%m%d%H%M%S') + f'{time.time_ns() % 1_000_000_000:09d}'
    work = ROOT / f'releases/git-{stamp}'
    run('git', 'clone', '--quiet', '--no-tags', '--single-branch', '--branch', 'production',
        PRODUCTION_REPO, str(work), timeout=120)
    if git_revision(work, 'HEAD') != candidate:
        raise ReleaseBlocked('GitHub production changed while cloning; the next run will recheck it.')
    release = ROOT / f'releases/git-{stamp}-{candidate[:12]}'
    work.rename(release)
    return release


def preview(image):
    sys.path.insert(0, str(ROOT))
    from smoke import smoke  # server-side, isolated checks

    name = f'spotlight-preview-{int(time.time())}'
    # Fresh, empty state: the preview never sees production data or secrets.
    docker('run', '-d', '--name', name, '-p', '127.0.0.1::3000', image, 'npm', 'run', 'dev', '--', '--hostname', '0.0.0.0')
    try:
        port = docker('port', name, '3000/tcp').rsplit(':', 1)[1]
        healthy(port)
        smoke(port)
    finally:
        docker('rm', '-f', name)
    print('Preview container passed smoke checks.', flush=True)


def backup_database(release):
    backup_dir = release / 'database-backup'
    backup_dir.mkdir(mode=0o700)
    for path in (ROOT / 'data/v3/d1/miniflare-D1DatabaseObject').glob('*.sqlite'):
        with sqlite3.connect(f'file:{path}?mode=ro', uri=True) as source, sqlite3.connect(backup_dir / path.name) as target:
            source.backup(target)
            assert target.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    print(f'Consistent production database backup verified in {backup_dir}.', flush=True)


def promote(release, image, sha, expected_live):
    require_forward_release(release, sha, expected_live)
    require_current_tip(sha)
    if image != f'{LIVE}:git-{sha[:12]}':
        raise ReleaseBlocked('The image tag does not match the production revision.')
    if docker('image', 'inspect', '--format',
              '{{index .Config.Labels "' + REVISION_LABEL + '"}}', image) != sha:
        raise ReleaseBlocked('The built image is missing its exact production revision label.')
    original = json.loads(docker('inspect', LIVE))[0]
    if original['Id'] != expected_live.container_id or live_revision() != expected_live:
        raise ReleaseBlocked('The live container changed during the build. Nothing was swapped.')
    rollback = f'{LIVE}-before-{sha[:12]}'
    assert not docker('ps', '-aq', '--filter', f'name=^{rollback}$'), f'{rollback} already exists'
    backup_database(release)
    env_path = release / 'runtime.env'
    fd = os.open(env_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as file: file.write('\n'.join(original['Config']['Env']) + '\n')
    args = ['run', '-d', '--name', LIVE, '--restart', original['HostConfig']['RestartPolicy']['Name'], '--env-file', str(env_path)]
    for target, bindings in original['HostConfig']['PortBindings'].items():
        for binding in bindings: args += ['-p', f'{binding["HostIp"] + ":" if binding["HostIp"] else ""}{binding["HostPort"]}:{target}']
    for mount in original['Mounts']:
        assert mount['Type'] == 'bind'
        args += ['-v', f'{mount["Source"]}:{mount["Destination"]}' + ('' if mount['RW'] else ':ro')]
    args += [image]  # the image's own CMD matches the live start command
    try:
        require_current_tip(sha)
        if live_revision() != expected_live:
            raise ReleaseBlocked('The live container changed before cutover. Nothing was swapped.')
        docker('stop', '-t', '25', expected_live.container_id)
        try:
            docker('rename', expected_live.container_id, rollback)
        except Exception:
            docker('start', expected_live.container_id)
            raise
        try:
            docker(*args)
            healthy(LIVE_PORT)
            deployed = json.loads(docker('inspect', LIVE))[0]
            if sorted(deployed['Config']['Env']) != sorted(original['Config']['Env']):
                raise RuntimeError('The deployed runtime environment changed.')
            if mounts(deployed) != mounts(original):
                raise RuntimeError('The deployed mounts changed.')
            if live_revision().revision != sha:
                raise RuntimeError('The running revision does not match the promoted commit.')
            run(sys.executable, str(release / 'deploy/smoke-reports.py'))
        except Exception:
            if docker('ps', '-aq', '--filter', f'name=^{LIVE}$'): docker('rm', '-f', LIVE)
            docker('rename', expected_live.container_id, LIVE)
            docker('start', expected_live.container_id)
            print('Previous production container restored.', flush=True)
            raise
    finally:
        env_path.unlink()
    print(f'Production healthy on {image}. Rollback container {rollback} and database backup retained.', flush=True)


def release_from_production(options):
    sha = production_tip()
    if options.ref not in ('production', sha):
        raise ReleaseBlocked(f'{options.ref} is not the current GitHub production tip ({sha}).')
    live = live_revision()
    if sha.startswith(live.revision):
        if not options.auto:
            print(f'Production already runs GitHub production {sha}; nothing to change.', flush=True)
        return
    state = ROOT / 'autodeploy.last'
    attempt = f'{sha} {live.container_id}'
    if options.auto and state.is_file() and state.read_text().strip() == attempt:
        return
    release = checkout(sha)
    require_forward_release(release, sha, live)
    require_current_tip(sha)
    if options.check:
        print(f'GitHub production {sha} is a forward release from live {live.revision}.', flush=True)
        return
    if options.auto:
        state.write_text(attempt + '\n')
    image = f'{LIVE}:git-{sha[:12]}'
    print(f'Building GitHub production {sha} from live {live.revision}.', flush=True)
    run('docker', 'build', '--label', f'{REVISION_LABEL}={sha}', '-t', image, str(release))
    preview(image)
    if options.promote or options.auto:
        promote(release, image, sha, live)
    else:
        print(f'Built and previewed {image}. Use --promote to release the current GitHub production tip.', flush=True)


def main():
    import fcntl  # Linux deployment host; the release policy itself is platform-neutral.

    parser = argparse.ArgumentParser()
    parser.add_argument('ref', nargs='?', default='production', help='production or the exact current production SHA')
    action = parser.add_mutually_exclusive_group()
    action.add_argument('--promote', action='store_true', help='promote the current GitHub production tip after preview')
    action.add_argument('--auto', action='store_true', help='timer: promote only a new, eligible release')
    action.add_argument('--check', action='store_true', help='check eligibility without building or promoting')
    options = parser.parse_args()
    with LOCK.open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if options.auto:
                return
            parser.exit(1, 'Another Spotlight deployment is in progress.\n')
        try:
            release_from_production(options)
        except ReleaseBlocked as exc:
            parser.exit(1, f'Spotlight deployment blocked: {exc}\n')


if __name__ == '__main__':
    main()
