"""End-to-end database migration drill. Run from the generator checkout."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class RestoreTest(unittest.TestCase):
    def test_restore_both_engines(self):
        with tempfile.TemporaryDirectory() as temp:
            canary = Path(temp) / "existing.db"
            canary.write_bytes(b"unchanged")
            env = dict(os.environ, DATABASE_URL=str(canary), KIMEPOP_TEST_POSTGRES="unusable")
            result = subprocess.run(
                ["python3", "scripts/rehearse_migration.py"], env=env,
                capture_output=True, text=True, timeout=300, check=False,
            )
            self.assertEqual(canary.read_bytes(), b"unchanged")
            self.assertEqual(result.returncode, 0, result.stderr)
            for engine in ("sqlite", "postgres"):
                self.assertIn(engine + " restored and verified", result.stdout)
            self.assertNotIn(str(canary), result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
