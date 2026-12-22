"""Synthetic values only. Do not read the production configuration file."""
import importlib.machinery
import importlib.util
from pathlib import Path
import unittest
import hashlib

loader = importlib.machinery.SourceFileLoader("hashes", str(Path(__file__).parent / "myteam-secret-hashes"))
spec = importlib.util.spec_from_loader(loader.name, loader)
hashes = importlib.util.module_from_spec(spec)
loader.exec_module(hashes)

REQUIRED = (
    'ADMIN_SESSION_SECRET="synthetic admin" # comment\n'
    'CRON_SECRET=synthetic cron\n'
    'DATABASE_URL="postgresql://test:synthetic%2Dpassword@localhost/test"\n'
)


class SecretHashTests(unittest.TestCase):
    def test_plausible_values(self):
        names, digests = hashes.production_hashes(REQUIRED + (
            'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY="first\\nsecond\\nthird"\n'
            'OTHER="first line\nsecond line" # comment\n'
            'OTHER=  another value # comment\n'
            'DIRECT_URL=postgresql://test:raw%2Dpassword@localhost/test\n'
            'APP_ENV=production\n'
        ))
        self.assertEqual(names, {"ADMIN_SESSION_SECRET", "CRON_SECRET", "DATABASE_URL",
                                 "GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", "OTHER", "DIRECT_URL"})
        for value in ("synthetic admin", "synthetic cron", "synthetic%2Dpassword", "synthetic-password",
                      "first\\nsecond\\nthird", "first\nsecond\nthird", "second", "first line\nsecond line",
                      "first line", "second line", "another value", "raw%2Dpassword", "raw-password"):
            with self.subTest(value=value):
                self.assertIn(hashlib.sha256(value.encode()).hexdigest(), digests)

    def test_required_values(self):
        for missing in ("ADMIN_SESSION_SECRET", "CRON_SECRET", "DATABASE_URL"):
            with self.subTest(missing=missing):
                text = "\n".join(line for line in REQUIRED.splitlines() if not line.startswith(missing + "="))
                with self.assertRaisesRegex(ValueError, missing):
                    hashes.production_hashes(text)
        for line in ('ADMIN_SESSION_SECRET="" # comment', 'CRON_SECRET= # comment',
                     'DATABASE_URL=postgresql://test@localhost/test'):
            with self.subTest(line=line), self.assertRaises(ValueError):
                hashes.production_hashes(REQUIRED + line + "\n")

    def test_duplicates(self):
        _, digests = hashes.production_hashes('CRON_SECRET=\n' + REQUIRED + 'CRON_SECRET="another"\n')
        for value in ("synthetic cron", "another"):
            self.assertIn(hashlib.sha256(value.encode()).hexdigest(), digests)


if __name__ == "__main__":
    unittest.main()
