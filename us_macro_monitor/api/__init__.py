"""BLOCK 02 -- read-only FastAPI analytical layer over BLOCK 01 persisted storage.

Run: ``uvicorn us_macro_monitor.api.app:app --port 8000``
Every number served is read from the BLOCK 01 SQLite store (opened read-only).
"""
