"""Local stand-in for the GitHub release list, for the rehearsal copy only. It serves the payloads in
FEED_JSON (re-read on every request) and logs every request. Usage: python3 -I feed.py PORT FEED_JSON LOG
Set REHEARSAL_RELEASE_REPOSITORY to match release_publication.py."""
import json, os, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
port, feed, logp = int(sys.argv[1]), sys.argv[2], sys.argv[3]
# The server reads regularstaff/regular-staff by its permanent ID, and any other repository by its name.
BY_ID = "/repositories/1308911820/"
NAME = os.environ.get("REHEARSAL_RELEASE_REPOSITORY", "regularstaff/regular-staff")
REPO = f"/repos/{NAME}/"
class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"  # HTTP/1.1 keep-alive matches what GitHub serves; HTTP/1.0 close-after-body crashed a copy home in undici.
    def log_message(self, *a): pass
    def send(self, code, body):
        b = json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        with open(logp, "a") as f: f.write(f"{time.time():.3f} GET {self.path}\n")
        pubs = json.load(open(feed))
        path = self.path.split("?")[0].replace(BY_ID, REPO, 1)
        if path == REPO + "releases":
            return self.send(200, [{"draft": False, "prerelease": False, "tag_name": p["tag_name"],
                                    "html_url": f"https://github.com/{NAME}/releases/tag/{p['tag_name']}", "target_commitish": p["payload"]["source_run"]["source_sha"],
                                    "published_at": p["published_at"], "assets": [{"id": p["proof_id"], "name": "publication.json"}, {"id": p["payload"]["artifact_id"], "name": "app.zip"}] + [{"id": int(a), "name": "linux-executor.zip"} for a in p["payload"].get("files", {})]} for p in pubs])
        for p in pubs:
            if path == REPO + f"releases/assets/{p['proof_id']}":
                return self.send(200, {k: v for k, v in p["payload"].items() if k != "files"})
            for asset, file in p["payload"].get("files", {}).items():
                if path == REPO + f"releases/assets/{asset}":
                    size = os.path.getsize(file)
                    self.send_response(200); self.send_header("Content-Type", "application/octet-stream"); self.send_header("Content-Length", str(size)); self.end_headers()
                    with open(file, "rb") as f:
                        while chunk := f.read(1 << 20): self.wfile.write(chunk)
                    return
        self.send(404, {"message": "Not Found"})
ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
