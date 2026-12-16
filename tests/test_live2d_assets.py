"""Offline checks for the Live2D renderer option in waifu-sprites.

These validate the pinned model/script inventory in dashboard/assets.json
and that the host page keeps third-party scripts inside the sandboxed
renderer iframe. They make no network requests and do not import the
plugin backend (which needs the Hermes-hosted FastAPI environment).
"""

import base64
import json
from pathlib import Path
import re
import unittest
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1]
DASHBOARD = ROOT / "dashboard"
PINS = {
    "Live2D/CubismWebSamples": "de9eb4bec4326b81fe67a54e84322fdc39bc7446",
    "guansss/pixi-live2d-display": "12148332b8838ca00ad76764e0e7521abf980e3b",
    "Eikanya/Live2d-model": "7e446cbd95ec352cdb0f73c079e4d075d7d528ac",
    "waifuai/waifu-companion": "f6f2b92a0c0d3576affd9e9c55473dc2035f8b71",
}
SCRIPTS = {
    "pixi": "https://cdn.jsdelivr.net/npm/pixi.js@6.5.10/dist/browser/pixi.min.js",
    "cubism": "https://cdn.jsdelivr.net/gh/waifuai/waifu-companion@f6f2b92a0c0d3576affd9e9c55473dc2035f8b71/app/live2dcubismcore.js",
    "live2d": "https://cdn.jsdelivr.net/npm/pixi-live2d-display@0.4.0/dist/cubism4.min.js",
}


class CatalogTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = json.loads((DASHBOARD / "assets.json").read_text(encoding="utf-8"))

    def assert_pinned_url(self, url, allow_npm=False):
        parsed = urlsplit(url)
        self.assertEqual(parsed.scheme, "https", url)
        self.assertEqual(parsed.netloc, "cdn.jsdelivr.net", url)
        self.assertFalse(parsed.query, url)
        self.assertFalse(parsed.fragment, url)
        if allow_npm and parsed.path.startswith("/npm/"):
            self.assertIn(url, SCRIPTS.values())
            return
        match = re.fullmatch(r"/gh/([^/]+/[^/@]+)@([a-f0-9]{40})/(.+)", parsed.path)
        self.assertIsNotNone(match, "Expected an immutable Git commit URL: " + url)
        repo, commit, _resource = match.groups()
        self.assertIn(repo, PINS)
        self.assertEqual(commit, PINS[repo])

    def test_exact_56_unique_models_and_default(self):
        self.assertEqual(self.catalog["schema"], 1)
        models = self.catalog["models"]
        ids = [model["id"] for model in models]
        self.assertEqual(len(models), 56)
        self.assertEqual(len(set(ids)), 56)
        self.assertEqual(self.catalog["defaultId"], "hiyori")
        for model in models:
            self.assertRegex(model["id"], r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
            self.assertTrue(model["name"].strip())

    def test_all_urls_are_pinned(self):
        for model in self.catalog["models"]:
            urls = [model["url"], model["image"]]
            urls.extend(r["url"] for r in model["resources"])
            urls.extend(o["url"] for o in model["omissions"])
            for url in urls:
                with self.subTest(model=model["id"], url=url):
                    self.assert_pinned_url(url)
        for script in self.catalog["scripts"]:
            self.assert_pinned_url(script["url"], allow_npm=True)
            self.assertRegex(script["sha256"], r"^[a-f0-9]{64}$")
            algorithm, digest = script["integrity"].split("-", 1)
            self.assertEqual(algorithm, "sha384")
            self.assertEqual(len(base64.b64decode(digest, validate=True)), 48)

    def test_manifest_integrity_matches_digest(self):
        for model in self.catalog["models"]:
            with self.subTest(model=model["id"]):
                self.assertRegex(model["manifestSha256"], r"^[a-f0-9]{64}$")
                expected = "sha256-" + base64.b64encode(
                    bytes.fromhex(model["manifestSha256"])).decode("ascii")
                self.assertEqual(model["manifestIntegrity"], expected)

    def test_renderer_runs_sri_scripts_in_opaque_sandbox(self):
        renderer = (DASHBOARD / "renderer.js").read_text(encoding="utf-8")
        host = (DASHBOARD / "waifu.js").read_text(encoding="utf-8")
        self.assertRegex(renderer, r"script\.integrity\s*=\s*asset\.integrity\s*;")
        self.assertRegex(renderer, r"script\.crossOrigin\s*=\s*['\"]anonymous['\"]")
        self.assertRegex(renderer, r"integrity\s*:\s*item\.manifestIntegrity")
        self.assertRegex(host, r"setAttribute\(\s*['\"]sandbox['\"]\s*,\s*['\"]allow-scripts['\"]\s*\)")
        self.assertRegex(renderer, r"delete\s+refs\.DisplayInfo\s*;")
        self.assertRegex(renderer, r"delete\s+entry\.Sound\s*;")
        self.assertNotIn("unsafe-eval", host)

    def test_renderer_setting_wiring(self):
        host = (DASHBOARD / "waifu.js").read_text(encoding="utf-8")
        api = (DASHBOARD / "plugin_api.py").read_text(encoding="utf-8")
        manifest = json.loads((DASHBOARD / "manifest.json").read_text(encoding="utf-8"))
        plugin_yaml = (ROOT / "plugin.yaml").read_text(encoding="utf-8")
        # Default stays sprites/video; live2d is an opt-in setting.
        self.assertIn('"renderer": "sprites"', api)
        self.assertIn('"live2d_model": "hiyori"', api)
        self.assertRegex(plugin_yaml, r"(?m)^  renderer:\s*$")
        self.assertIn('live2d', host)
        self.assertIn("LIVE2D_EMOTION", host)
        # Catalog/manifest/plugin versions move together.
        version = re.search(r"(?m)^version:\s*(\S+)", plugin_yaml).group(1).strip("\"'")
        self.assertEqual(manifest["version"], version)
        self.assertEqual(manifest["name"], "waifu-sprites")
        for field in ("entry", "css", "api"):
            self.assertTrue((DASHBOARD / manifest[field]).is_file(), field)
        for extra in ("renderer.html", "renderer.js", "renderer.css", "assets.json"):
            self.assertTrue((DASHBOARD / extra).is_file(), extra)


if __name__ == "__main__":
    unittest.main()
