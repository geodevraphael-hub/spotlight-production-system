"""Verify the production release policy without a Docker daemon or production credentials."""
import argparse
import contextlib
import importlib.util
import io
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location(
    'release', Path(__file__).resolve().parents[1] / 'deploy' / 'deploy-release.py')
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)


class ProductionReleasePolicyTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.remote = Path(temp.name) / 'repo'
        self.remote.mkdir()
        self.root = Path(temp.name) / 'installed'
        (self.root / 'releases').mkdir(parents=True)
        self.git('init', '-q', '-b', 'production')
        self.base = self.commit('old baseline')
        self.live_sha = self.commit('deployed work')
        self.next_sha = self.commit('forward release')
        self.git('switch', '-q', '-c', 'parallel', self.base)
        self.divergent_sha = self.commit('unrelated work')
        self.git('switch', '-q', 'production')
        for name, value in (('PRODUCTION_REPO', str(self.remote)), ('ROOT', self.root)):
            override = patch.object(release, name, value)
            override.start()
            self.addCleanup(override.stop)
        self.current = release.LiveRevision('a' * 64, self.live_sha)

    def git(self, *args):
        return subprocess.check_output(
            ['git', '-C', str(self.remote), '-c', 'user.name=Deploy Test',
             '-c', 'user.email=deploy-test@example.invalid',
             '-c', 'commit.gpgsign=false', *args], text=True,
        ).strip()

    def commit(self, message):
        self.git('commit', '-q', '--allow-empty', '-m', message)
        return self.git('rev-parse', 'HEAD')

    def tip(self, name):
        self.git('reset', '--soft', name)

    @staticmethod
    def options(ref='production', auto=True, promote=False, check=False):
        return argparse.Namespace(ref=ref, auto=auto, promote=promote, check=check)

    def test_auto_allows_a_forward_release_once(self):
        original = release.run
        with (patch.object(release, 'live_revision', return_value=self.current),
              patch.object(release, 'run') as command,
              patch.object(release, 'preview') as preview,
              patch.object(release, 'promote') as promote):
            def intercepted(*args, **kwargs):
                if args[0] == 'docker':
                    self.assertEqual(args[1:4], ('build', '--label', f'{release.REVISION_LABEL}={self.next_sha}'))
                    return None
                return original(*args, **kwargs)

            command.side_effect = intercepted
            release.release_from_production(self.options())
            release.release_from_production(self.options())
            preview.assert_called_once_with(f'spotlight-planner:git-{self.next_sha[:12]}')
            self.assertEqual(promote.call_args.args[-2:], (self.next_sha, self.current))
            promote.assert_called_once()

    def test_same_live_tip_is_a_noop(self):
        live = release.LiveRevision(self.current.container_id, self.next_sha[:12])
        with (patch.object(release, 'live_revision', return_value=live),
              patch.object(release, 'checkout') as checkout):
            release.release_from_production(self.options())
            checkout.assert_not_called()

    def test_auto_blocks_older_or_unrelated_branch_tips_before_build(self):
        for candidate in (self.base, self.divergent_sha):
            with self.subTest(candidate=candidate):
                self.tip(candidate)
                with (patch.object(release, 'live_revision', return_value=self.current),
                      patch.object(release, 'preview') as preview,
                      patch.object(release, 'promote') as promote):
                    with self.assertRaises(release.ReleaseBlocked):
                        release.release_from_production(self.options())
                    preview.assert_not_called()
                    promote.assert_not_called()
                    self.assertFalse((self.root / 'autodeploy.last').exists())

    def test_rejects_non_ancestor_even_if_commit_object_exists(self):
        self.git('switch', '-q', 'parallel')
        with self.assertRaisesRegex(release.ReleaseBlocked, 'does not descend'):
            release.require_forward_release(self.remote, self.divergent_sha, self.current)

    def test_manual_promotion_rejects_a_non_tip(self):
        with patch.object(release, 'checkout') as checkout:
            with self.assertRaisesRegex(release.ReleaseBlocked, 'not the current GitHub production tip'):
                release.release_from_production(self.options(ref=self.live_sha, promote=True, auto=False))
            checkout.assert_not_called()

    def test_unknown_or_inconsistent_running_image_fails_closed(self):
        for image in ('spotlight-planner:manual', f'spotlight-planner:git-{self.live_sha[:12]} {self.base}'):
            with (self.subTest(image=image),
                  patch.object(release, 'docker', return_value=f'{self.current.container_id} {image}')):
                with self.assertRaises(release.ReleaseBlocked):
                    release.live_revision()

    def test_branch_change_during_build_blocks_promotion_before_docker(self):
        work = release.checkout(self.next_sha)
        self.tip(self.base)
        with patch.object(release, 'docker') as docker:
            with self.assertRaisesRegex(release.ReleaseBlocked, 'not the current GitHub production tip'):
                release.promote(work, f'spotlight-planner:git-{self.next_sha[:12]}', self.next_sha, self.current)
            docker.assert_not_called()

    def test_live_change_after_build_blocks_replacement(self):
        work = release.checkout(self.next_sha)
        with patch.object(release, 'docker', side_effect=[self.next_sha, '[{"Id":"moved"}]']) as docker:
            with self.assertRaisesRegex(release.ReleaseBlocked, 'live container changed'):
                release.promote(work, f'spotlight-planner:git-{self.next_sha[:12]}', self.next_sha, self.current)
            self.assertEqual(docker.call_count, 2)

    def test_check_is_read_only_to_the_running_app(self):
        with (patch.object(release, 'live_revision', return_value=self.current),
              patch.object(release, 'docker') as docker,
              contextlib.redirect_stdout(io.StringIO()) as output):
            release.release_from_production(self.options(auto=False, check=True))
            self.assertIn('forward release', output.getvalue())
            docker.assert_not_called()


if __name__ == '__main__':
    unittest.main()
