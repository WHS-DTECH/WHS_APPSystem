import json
import os

import psycopg
from cryptography.fernet import Fernet


def verify_recovered_data(database_url, key):
    cipher = Fernet(key)
    with psycopg.connect(database_url) as connection:
        students = connection.execute("SELECT encrypted_data FROM students").fetchall()
        options = connection.execute("SELECT encrypted_value FROM custom_options").fetchall()
    for (token,) in students:
        value = json.loads(cipher.decrypt(bytes(token)))
        if not isinstance(value, dict):
            raise ValueError("A recovered Guidance student record is not an object.")
    for (token,) in options:
        cipher.decrypt(bytes(token)).decode("utf-8")
    return {"students": len(students), "custom_options": len(options)}


def main():
    database_url = os.environ["GUIDANCE_RECOVERY_VERIFY_DATABASE_URL"]
    key = os.environ["GUIDANCE_COUNSELLOR_ENCRYPTION_KEY"].encode("ascii")
    print(json.dumps(verify_recovered_data(database_url, key)))


if __name__ == "__main__":
    main()
