import gc
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from cryptography.fernet import Fernet, InvalidToken

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "hosted-apps" / "guidance-counsellor-app"))

from database import StudentBackend


class GuidanceEncryptionKeyTests(unittest.TestCase):
    def test_configured_key_reads_legacy_and_encrypts_new_records(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "guidance.db")
            with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": ""}):
                legacy = StudentBackend(test_db_path=path)
                legacy.upsert_student("old", {"student_id": "old", "notes": "legacy test note"})
                legacy.add_custom_option("type", "legacy option")
            key = Fernet.generate_key()
            with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": key.decode("ascii")}):
                backend = StudentBackend(test_db_path=path)
                self.assertEqual(backend.get_student("old")["notes"], "legacy test note")
                self.assertEqual(backend.get_custom_options("type"), ["legacy option"])
                backend.upsert_student("new", {"student_id": "new", "notes": "new test note"})
                backend.add_custom_option("type", "new option")
                ciphertext = backend._execute(
                    "SELECT encrypted_data FROM students WHERE student_id = ?", ("new",), fetch="one"
                )[0]
                self.assertIn(b"new test note", Fernet(key).decrypt(ciphertext))
                with self.assertRaises(InvalidToken):
                    Fernet(legacy.key).decrypt(ciphertext)
            gc.collect()

    def test_invalid_key_and_unreadable_data_fail_explicitly(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "guidance.db")
            with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": "invalid"}):
                with self.assertRaises(ValueError):
                    StudentBackend(test_db_path=path)
            with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": ""}):
                backend = StudentBackend(test_db_path=path)
                backend._execute(
                    "INSERT INTO students (student_id, encrypted_data) VALUES (?, ?)",
                    ("bad", b"unreadable"),
                )
                with self.assertRaises(InvalidToken):
                    backend.get_all_students_list()
                backend._execute(
                    "INSERT INTO custom_options (category, encrypted_value) VALUES (?, ?)",
                    ("type", b"unreadable"),
                )
                with self.assertRaises(InvalidToken):
                    backend.get_custom_options("type")
            gc.collect()


if __name__ == "__main__":
    unittest.main()
