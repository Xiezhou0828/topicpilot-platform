import base64
from hashlib import sha256
from io import BytesIO
from zipfile import ZipFile

import pytest

from topicpilot_api.v20_packet_transport import FILES, unpack


def packet(tmp_path, names):
    blob = BytesIO()
    with ZipFile(blob, "w") as z:
        for name in names:
            z.writestr(name, "test only")
    data = blob.getvalue()
    src = tmp_path / "packet.b64"
    src.write_bytes(base64.b64encode(data))
    return src, sha256(data).hexdigest()


def test_private_exact_file_set_roundtrip(tmp_path):
    src, digest = packet(tmp_path, FILES)
    dst = tmp_path / "out"
    assert unpack(src, dst, digest) == len(FILES)
    assert (dst / "master/stock-master-review.csv").read_text() == "test only"


def test_packet_hash_is_checked_before_extraction(tmp_path):
    src, _ = packet(tmp_path, FILES)
    dst = tmp_path / "out"
    with pytest.raises(ValueError, match="DIGEST_MISMATCH"):
        unpack(src, dst, "0" * 64)
    assert not dst.exists()


def test_unexpected_zip_path_is_rejected(tmp_path):
    src, digest = packet(tmp_path, FILES | {"../bad"})
    dst = tmp_path / "out"
    with pytest.raises(ValueError, match="FILE_SET_MISMATCH"):
        unpack(src, dst, digest)
    assert not dst.exists() and not (tmp_path / "bad").exists()
