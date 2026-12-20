import os
import hashlib
from pathlib import Path
import sys
import unittest
import uuid
from unittest.mock import patch

import psycopg
from cryptography.fernet import Fernet, InvalidToken
from psycopg import sql
from psycopg.conninfo import make_conninfo

ROOT = Path(__file__).resolve().parents[1]
URL = os.getenv("GUIDANCE_RECOVERY_TEST_DATABASE_URL")
sys.dont_write_bytecode = True


@unittest.skipUnless(URL, "Set GUIDANCE_RECOVERY_TEST_DATABASE_URL to an isolated test database.")
class GuidanceRecoveryHostedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "guidance_hosted_test_" + uuid.uuid4().hex
        cls.admin = psycopg.connect(URL, autocommit=True)
        cls.admin.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(cls.schema)))
        cls.addClassCleanup(cls.admin.close)
        cls.addClassCleanup(lambda: cls.admin.execute(
            sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(cls.schema))))
        cls.connection = make_conninfo(URL, options=f"-c search_path={cls.schema}")
        old_environment = os.environ.copy()
        cls.addClassCleanup(lambda: (os.environ.clear(), os.environ.update(old_environment)))
        os.environ.update({
            "DATABASE_URL": cls.connection,
            "WHS_APP_MODULE": "app:app",
            "WHS_PROXY_TOKEN": "dummy-proxy-token",
            "WHS_ROLE_MANAGEMENT_URL": "/dummy-roles",
            "SCRIPT_NAME": "/apps/guidance-counsellor-app",
            "SECRET_KEY": "dummy-session-secret",
            "GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": Fernet.generate_key().decode("ascii"),
        })
        os.environ.pop("GUIDANCE_COUNSELLOR_RECOVERY_ENABLED", None)
        old_modules = {name: sys.modules.pop(name, None) for name in ("app", "whs_host")}
        def restore_modules():
            for name, module in old_modules.items():
                sys.modules.pop(name, None)
                if module is not None:
                    sys.modules[name] = module
        cls.addClassCleanup(restore_modules)
        sys.path.insert(0, str(ROOT / "hosted-apps" / "guidance-counsellor-app"))
        sys.path.insert(0, str(ROOT / "hosted-apps" / "_host"))
        import whs_host
        import app
        cls.hosted = whs_host.app
        cls.guidance = app
        migration = (ROOT / "hosted-apps" / "guidance-counsellor-app" / "migrations" /
                     "001_recovery_pause.sql").read_text(encoding="utf-8")
        with psycopg.connect(cls.connection) as connection:
            connection.execute(migration)
        os.environ["GUIDANCE_COUNSELLOR_RECOVERY_ENABLED"] = "true"

    def setUp(self):
        with psycopg.connect(self.connection) as connection:
            connection.execute("SELECT set_config('whs.guidance_recovery','enabled',true)")
            connection.execute("DELETE FROM students")
            connection.execute("DELETE FROM custom_options")
            connection.execute("UPDATE guidance_recovery_control SET paused=true,generation=0,encryption_key_fingerprint=NULL")

    def test_pause_and_generation_guard_the_hosted_forms_and_database(self):
        client = self.hosted.test_client()
        headers = {"X-WHS-Token": "dummy-proxy-token", "X-WHS-User": "dummy@example.test",
                   "X-WHS-Role": "Counsellor"}
        with psycopg.connect(self.connection) as connection:
            connection.execute("UPDATE guidance_recovery_control SET paused=false")
        page = client.get("/students/edit", headers=headers)
        self.assertEqual(page.status_code, 200)
        self.assertIn('name="_guidance_generation" value="0"', page.get_data(as_text=True))
        form = {"student_id": "DUMMY-1", "full_name": "Dummy Student", "_guidance_generation": "0"}
        self.assertEqual(client.post("/students/edit", headers=headers, data=form).status_code, 302)
        with psycopg.connect(self.connection) as connection:
            connection.execute("UPDATE guidance_recovery_control SET paused=true, generation=generation+1")
        self.assertEqual(client.post("/students/edit", headers=headers, data=form).status_code, 503)
        with psycopg.connect(self.connection) as connection:
            connection.execute("UPDATE guidance_recovery_control SET paused=false")
        self.assertEqual(client.post("/students/edit", headers=headers, data=form).status_code, 409)
        with self.hosted.test_request_context("/students/edit", method="POST"):
            from flask import g
            g.guidance_generation = "0"
            with self.assertRaises(psycopg.errors.ObjectNotInPrerequisiteState):
                self.guidance.live_backend.upsert_student("DUMMY-2", {"student_id": "DUMMY-2"})
        page = client.get("/students/edit", headers=headers)
        self.assertIn('name="_guidance_generation" value="1"', page.get_data(as_text=True))
        form["_guidance_generation"] = "1"
        self.assertEqual(client.post("/students/edit", headers=headers, data=form).status_code, 302)

    def test_key_rotation_requires_pause_and_rolls_back_if_any_token_is_invalid(self):
        from key_rotation import assert_database_separation, rotate_guidance_data
        from verify_recovery import verify_recovered_data
        with self.assertRaisesRegex(RuntimeError, "must not use"):
            assert_database_separation(self.connection, [self.connection])
        legacy = Fernet(self.guidance.live_backend.key)
        new_key = Fernet.generate_key()
        newer = Fernet(new_key)
        with psycopg.connect(self.connection) as connection:
            connection.execute("UPDATE guidance_recovery_control SET paused=false")
        with self.assertRaisesRegex(RuntimeError, "Pause Guidance"):
            rotate_guidance_data(self.connection, self.guidance.live_backend.key, new_key)
        with psycopg.connect(self.connection) as connection:
            connection.execute("UPDATE guidance_recovery_control SET paused=true")
            connection.execute("SELECT set_config('whs.guidance_recovery','enabled',true)")
            connection.execute("DELETE FROM students")
            connection.execute("DELETE FROM custom_options")
            connection.execute(
                "INSERT INTO students (student_id,encrypted_data) VALUES (%s,%s),(%s,%s)",
                ("old", legacy.encrypt(b'{"student_id":"old"}'), "bad", b"invalid"),
            )
            connection.execute(
                "INSERT INTO custom_options (category,encrypted_value) VALUES (%s,%s)",
                ("type", legacy.encrypt(b"dummy option")),
            )
        from database import StudentBackend
        with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": new_key.decode("ascii")}):
            with self.assertRaisesRegex(RuntimeError, "rotation is not valid"):
                StudentBackend()
        with self.assertRaises(InvalidToken):
            rotate_guidance_data(self.connection, self.guidance.live_backend.key, new_key)
        with psycopg.connect(self.connection) as connection:
            old = connection.execute("SELECT encrypted_data FROM students WHERE student_id='old'").fetchone()[0]
            self.assertEqual(legacy.decrypt(old), b'{"student_id":"old"}')
            connection.execute("SELECT set_config('whs.guidance_recovery','enabled',true)")
            connection.execute("DELETE FROM students WHERE student_id='bad'")
        counts = rotate_guidance_data(self.connection, self.guidance.live_backend.key, new_key)
        self.assertEqual(counts, {"students": 1, "custom_options": 1})
        with psycopg.connect(self.connection) as connection:
            student = connection.execute("SELECT encrypted_data FROM students WHERE student_id='old'").fetchone()[0]
            option = connection.execute("SELECT encrypted_value FROM custom_options").fetchone()[0]
            fingerprint = connection.execute(
                "SELECT encryption_key_fingerprint FROM guidance_recovery_control WHERE singleton"
            ).fetchone()[0]
        self.assertEqual(newer.decrypt(student), b'{"student_id":"old"}')
        self.assertEqual(newer.decrypt(option), b"dummy option")
        self.assertEqual(fingerprint, hashlib.sha256(new_key).hexdigest())
        with self.assertRaises(InvalidToken):
            legacy.decrypt(student)
        self.assertEqual(verify_recovered_data(self.connection, new_key),
                         {"students": 1, "custom_options": 1})
        with self.assertRaises(InvalidToken):
            verify_recovered_data(self.connection, Fernet.generate_key())
        with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": new_key.decode("ascii")}):
            protected = StudentBackend()
            self.assertEqual(protected.get_student("old")["student_id"], "old")
            with self.assertRaises(InvalidToken):
                protected.cipher.decrypt(legacy.encrypt(b"legacy data"))
        with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": Fernet.generate_key().decode("ascii")}):
            with self.assertRaisesRegex(RuntimeError, "rotation is not valid"):
                StudentBackend()
        with patch.dict(os.environ, {"GUIDANCE_COUNSELLOR_ENCRYPTION_KEY": ""}):
            with self.assertRaisesRegex(RuntimeError, "encryption key"):
                StudentBackend()


if __name__ == "__main__":
    unittest.main()
