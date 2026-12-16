from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from stage_chunks import stage


class Deployment(TestCase):
    def test_retains_one_generation_without_overwriting_or_republishing_other_files(self):
        with TemporaryDirectory() as root:
            snapshot = Path(root) / "snapshot"
            builds = [Path(root) / str(i) for i in range(3)]
            for index, build in enumerate(builds):
                build.mkdir()
                (build / f"route-a_bC100{index}.js").write_text("route")
                (build / "shared-01234567.css").write_text(str(index))
                if not index:
                    for name in ("index.html", "config.js", "route-a_bC1000.js.map"):
                        (build / name).write_text("private")
                    (build / "linked-12345678.js").symlink_to(build / "config.js")
                stage(build, snapshot)
            self.assertEqual(
                {p.name for p in builds[1].iterdir()},
                {"route-a_bC1000.js", "route-a_bC1001.js", "shared-01234567.css"},
            )
            self.assertEqual((builds[1] / "shared-01234567.css").read_text(), "1")
            self.assertFalse((builds[2] / "route-a_bC1000.js").exists())
            self.assertTrue((builds[2] / "route-a_bC1001.js").exists())
