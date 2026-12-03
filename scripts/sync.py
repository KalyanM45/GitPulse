"""Sync every connected user from your machine: python scripts/sync.py

Same as `python -m app.cron` from backend/. In production the Lambda sync worker
runs the scheduled syncs instead (backend/app/cron.py, template.yaml).
"""
import os
import sys

BACKEND = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend")
sys.path.insert(0, BACKEND)

from dotenv import load_dotenv  # noqa: E402

load_dotenv(os.path.join(BACKEND, ".env"))

from app.cron import main  # noqa: E402

if __name__ == "__main__":
    main()
