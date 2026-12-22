# Credentials

This area stores named API keys, encrypted. Public routes return metadata only. Requests for a key and their delivery are in `requests/`. [Credentials](../../docs/credentials.md) describes the system.

Stored credentials stay readable only while the AES-256-GCM format and the exact associated-data bytes stay the same.

`fixtures/python-cipher.json` checks this. An earlier server produced it, and nothing regenerates it. Its key and values are public synthetic test data, never live credentials.
