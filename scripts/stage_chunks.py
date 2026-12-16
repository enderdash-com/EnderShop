"""Stage one previous release of public Vite chunks for already-open tabs."""

import re
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

CHUNK = re.compile(r"[A-Za-z0-9_$.@{}~-]+-[A-Za-z0-9_-]{8}\.(?:js|css)")


def chunks(folder):
    for path in folder.iterdir():
        if CHUNK.fullmatch(path.name) and not path.is_symlink() and path.is_file():
            yield path


def stage(assets, snapshot):
    # Snapshot this build before merging, so a third release cannot accumulate.
    snapshot.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=snapshot.parent) as tmp:
        current = Path(tmp)
        for path in chunks(assets):
            shutil.copyfile(path, current / path.name)
        if not any(current.iterdir()):
            raise RuntimeError(f"No hashed Vite chunks found in {assets}")
        for path in chunks(snapshot):
            target = assets / path.name
            if not target.exists() and not target.is_symlink():
                shutil.copyfile(path, target)
            path.unlink()
        for path in current.iterdir():
            path.rename(snapshot / path.name)


if __name__ == "__main__":
    stage(
        Path(".cloudflare/output/v1/workers/default/assets/assets"),
        Path(".turbo/production-chunks"),
    )
