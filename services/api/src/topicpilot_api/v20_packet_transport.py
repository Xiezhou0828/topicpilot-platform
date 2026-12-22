"""Bounded private packet reconstruction. No payload logs or public artifacts."""

from __future__ import annotations

import base64
import sys
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

FILES = frozenset(
    {
        "plan.json",
        "catalog.json",
        "roles.json",
        "score.json",
        "research.json",
        "master/manifest.json",
        "master/stock-master-review.csv",
    }
)
MAX_BYTES = 16 * 1024 * 1024
MAX_ENCODED = 3 * 1024 * 1024


def unpack(encoded: Path, destination: Path, expected_sha: str):
    if encoded.stat().st_size > MAX_ENCODED:
        raise ValueError("JOINT_PACKET_TOO_LARGE")
    blob = base64.b64decode(encoded.read_bytes(), validate=True)
    if sha256(blob).hexdigest() != expected_sha:
        raise ValueError("JOINT_PACKET_DIGEST_MISMATCH")
    with ZipFile(BytesIO(blob)) as z:
        items = z.infolist()
        if set(x.filename for x in items) != FILES or len(items) != len(FILES):
            raise ValueError("JOINT_PACKET_FILE_SET_MISMATCH")
        if sum(x.file_size for x in items) > MAX_BYTES:
            raise ValueError("JOINT_PACKET_EXPANSION_TOO_LARGE")
        destination.mkdir(mode=0o700, parents=False, exist_ok=False)
        for row in items:
            # Names are matched to a fixed allowlist before any extraction.
            if row.is_dir() or row.flag_bits & 1:
                raise ValueError("JOINT_PACKET_UNEXPECTED_MEMBER")
            target = destination / row.filename
            target.parent.mkdir(mode=0o700, exist_ok=True)
            with target.open("xb") as f:
                f.write(z.read(row))
    return len(items)


if __name__ == "__main__":
    try:
        count = unpack(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
    except Exception:
        print("JOINT_PACKET_REJECTED", file=sys.stderr)
        raise SystemExit(1) from None
    print(f"Private packet verified: {count} files")
