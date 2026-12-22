"""Send the release requests of a rehearsal copy to the local feed. Use it on the copy only.
Usage: python3 -I point_at_feed.py COPY_APP_DIR FEED_PORT
It fails when it finds no GitHub address, because the copy then asks the real GitHub."""
import sys
from pathlib import Path

app, port = Path(sys.argv[1]), int(sys.argv[2])
GITHUB = "https://api.github.com/"
# A release from before 22 December 2026 also has the address in the last two files.
files = [app / "server" / name for name in (
    "environments/release/source.ts", "environments/updates/provider.ts",
    "server_move/packages/github_releases.ts")]
found = {path: path.read_text().count(GITHUB) for path in files}
if not found[files[0]]:
    raise SystemExit(f"No GitHub address in {files[0]}. Find where the release requests go now.")
for path, count in found.items():
    if count:
        path.write_text(path.read_text().replace(GITHUB, f"http://127.0.0.1:{port}/"))
        print(f"{path}: {count}")
