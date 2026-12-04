import hashlib
import io
import json
import tarfile
import unittest
from install import assert_blank_application_archive


def validate(files):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tar:
        for name, blob in files.items():
            item = tarfile.TarInfo("chives-main/" + name)
            item.size = len(blob)
            tar.addfile(item, io.BytesIO(blob))
    buf.seek(0)
    with tarfile.open(fileobj=buf) as tar:
        assert_blank_application_archive(tar, prefix="chives-main")


def release(**fields):
    path = "stocks/600001.SH.json"
    obj = json.dumps(dict(code="600001.SH", **fields)).encode()
    manifest = dict(schema=2, publishedAt="2026-12-04", files=[dict(path=path, sha256=hashlib.sha256(obj).hexdigest())])
    return {"featured-data/" + path: obj, "featured-data/catalog.json": json.dumps(manifest).encode()}


class FeatureArchive(unittest.TestCase):
    def test_public_strategy_allowed(self):
        validate(release(strategy="公开策略"))

    def test_private_result_not_distributable(self):
        for files in [release(valuation=dict(low=25)), release(score=3),
                      {"user-data/user/portfolio/ai-estimates.json": b"{}"},
                      {"fixtures/ai-estimates.json": b"{}"}]:
            with self.subTest(files=list(files)), self.assertRaises(ValueError):
                validate(files)

    def test_uncatalogued_and_tampered_files_rejected(self):
        for name in ["featured-data/rankings/extra.json", "featured-data/stocks/600001.SH.json"]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                validate({**release(), name: b'{"code":"600001.SH","analysis":"changed"}'})

    def test_even_a_valid_published_ranking_cannot_ship(self):
        import json
        key = "rankings/in.json"
        blob = b'{"board":{"rows":[]}}'
        catalog = dict(schema=2, files=[dict(path=key, sha256=hashlib.sha256(blob).hexdigest())])
        with self.assertRaises(ValueError):
            validate({"featured-data/" + key: blob, "featured-data/catalog.json": json.dumps(catalog).encode()})
