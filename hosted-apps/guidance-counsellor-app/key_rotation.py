import hmac
import hashlib
import os

import psycopg
from cryptography.fernet import Fernet, MultiFernet

from database import StudentBackend


def assert_database_separation(target_url, protected_urls):
    def identity(url):
        with psycopg.connect(url, connect_timeout=10) as connection:
            row = connection.execute(
                "SELECT current_database(), inet_server_addr()::text, inet_server_port()"
            ).fetchone()
        if not row or not row[1] or not row[2]:
            raise RuntimeError("Database separation could not be verified.")
        return row

    if not protected_urls:
        raise RuntimeError("Core database separation must be configured before key rotation.")
    target = identity(target_url)
    for url in protected_urls:
        if identity(url) == target:
            raise RuntimeError("Guidance key rotation must not use a Core or other protected database.")


def rotate_guidance_data(database_url, legacy_key, new_key):
    legacy_key = legacy_key.encode("ascii") if isinstance(legacy_key, str) else legacy_key
    new_key = new_key.encode("ascii") if isinstance(new_key, str) else new_key
    if hmac.compare_digest(legacy_key, new_key):
        raise ValueError("The new Guidance encryption key must differ from the legacy key.")
    new_cipher = Fernet(new_key)
    transition_cipher = MultiFernet([new_cipher, Fernet(legacy_key)])
    with psycopg.connect(database_url) as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT paused FROM guidance_recovery_control WHERE singleton FOR UPDATE")
            state = cursor.fetchone()
            if state is None or not state[0]:
                raise RuntimeError("Pause Guidance changes before rotating the encryption key.")
            cursor.execute("SELECT set_config('whs.guidance_recovery', 'enabled', true)")
            cursor.execute("LOCK TABLE students, custom_options IN SHARE ROW EXCLUSIVE MODE")
            cursor.execute("SELECT student_id, encrypted_data FROM students")
            students = cursor.fetchall()
            cursor.execute("SELECT category, encrypted_value FROM custom_options")
            options = cursor.fetchall()
            for student_id, token in students:
                rotated = transition_cipher.rotate(bytes(token))
                new_cipher.decrypt(rotated)
                cursor.execute("UPDATE students SET encrypted_data=%s WHERE student_id=%s", (rotated, student_id))
            for category, token in options:
                original = bytes(token)
                rotated = transition_cipher.rotate(original)
                new_cipher.decrypt(rotated)
                cursor.execute(
                    "UPDATE custom_options SET encrypted_value=%s WHERE category=%s AND encrypted_value=%s",
                    (rotated, category, original),
                )
            fingerprint = hashlib.sha256(new_key).hexdigest()
            cursor.execute(
                "UPDATE guidance_recovery_control SET encryption_key_fingerprint=%s, generation=generation+1 WHERE singleton",
                (fingerprint,),
            )
    return {"students": len(students), "custom_options": len(options)}


def main():
    new_key = os.getenv("GUIDANCE_COUNSELLOR_ENCRYPTION_KEY", "").strip()
    if not new_key:
        raise RuntimeError("Configure the protected Guidance encryption key before rotation.")
    if os.getenv("GUIDANCE_COUNSELLOR_RECOVERY_ENABLED") != "true":
        raise RuntimeError("Enable the Guidance recovery safeguards before key rotation.")
    target_url = os.getenv("GUIDANCE_COUNSELLOR_APP_DATABASE_URL", "").strip()
    if not target_url:
        raise RuntimeError("Configure the separate Guidance database before key rotation.")
    protected_keys = [
        "DATABASE_URL", "INTERNATIONAL_DATABASE_URL", "INTEGRATION_KAMAR_DATABASE_URL",
        "TEACHER_PLANNER_DATABASE_URL", "ASSESSMENT_MANAGER_DATABASE_URL", "LEARNING_AREA_MANAGER_DATABASE_URL",
        "DTECH_DATABASE_URL", "CLASS_TRAINING_DATABASE_URL", "INTEGRATION_FOOD_ROOM_DATABASE_URL",
        "INTEGRATION_LEARNING_SITES_DATABASE_URL", "INTEGRATION_SEWING_HUB_DATABASE_URL",
        "INTEGRATION_WORKSHOP_DATABASE_URL",
    ]
    core_url = os.getenv("DATABASE_URL", "").strip()
    if not core_url:
        raise RuntimeError("Configure the Core database so separation can be verified.")
    assert_database_separation(target_url, [os.environ[key] for key in protected_keys if os.getenv(key)])
    os.environ["DATABASE_URL"] = target_url
    backend = StudentBackend()
    if not backend.use_postgres:
        raise RuntimeError("Guidance key rotation requires its separate PostgreSQL database.")
    counts = rotate_guidance_data(backend.database_url, backend.key, new_key)
    print(f"Rotated {counts['students']} student records and {counts['custom_options']} options.")


if __name__ == "__main__":
    main()
