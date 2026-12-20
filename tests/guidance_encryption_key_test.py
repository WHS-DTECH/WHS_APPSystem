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
    def test_requires_configured_key_and_does_not_read_other_key_data(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "guidance.db")
            with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": ""}):
                with self.assertRaisesRegex(RuntimeError, "encryption key"):
                    StudentBackend(test_db_path=path)
            original_key = Fernet.generate_key()
            with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": original_key.decode("ascii")}):
                original = StudentBackend(test_db_path=path)
                original.upsert_student("old", {"student_id": "old", "notes": "dummy"})
                original.add_custom_option("type", "dummy option")
            other_key = Fernet.generate_key()
            with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": other_key.decode("ascii")}):
                backend = StudentBackend(test_db_path=path)
                with self.assertRaises(InvalidToken):
                    backend.get_student("old")
                with self.assertRaises(InvalidToken):
                    backend.get_custom_options("type")
            gc.collect()

    def test_invalid_key_and_unreadable_data_fail_explicitly(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "guidance.db")
            with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": "invalid"}):
                with self.assertRaises(ValueError):
                    StudentBackend(test_db_path=path)
            with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": Fernet.generate_key().decode("ascii")}):
                backend = StudentBackend(test_db_path=path)
                backend._execute("INSERT INTO students (student_id, encrypted_data) VALUES (?, ?)", ("bad", b"unreadable"))
                with self.assertRaises(InvalidToken):
                    backend.get_all_students_list()
                backend._execute("INSERT INTO custom_options (category, encrypted_value) VALUES (?, ?)", ("type", b"unreadable"))
                with self.assertRaises(InvalidToken):
                    backend.get_custom_options("type")
            gc.collect()

    def test_rotation_requires_an_explicit_legacy_key(self):
        from key_rotation import main
        with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": Fernet.generate_key().decode("ascii"),
                                     "GUIDANCE_COUNSELLOR_LEGACY_ENCRYPTION_KEY": ""}):
            with self.assertRaisesRegex(RuntimeError, "legacy Guidance key"):
                main()


if __name__ == "__main__":
    unittest.main()
