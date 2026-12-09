import os
import sys
import tempfile
from pathlib import Path

# Tests must never touch the real boards/users databases or collected sketches unless opted in.
os.environ["DATABASE_URL"] = os.environ.get("MANIFEST_TEST_DATABASE_URL", "")
os.environ.setdefault("MANIFEST_DATA", tempfile.mkdtemp(prefix="manifest-test-"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
