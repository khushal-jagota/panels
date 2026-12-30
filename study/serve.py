"""Loopback only. No directory listing, build logs, or repository paths."""
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
import json,html,mimetypes, re, shutil, urllib.parse
base = Path(__file__).resolve().parents[2]/"build-cache/browser"
root = base/"build/browser/Regular"
assets = Path(__file__).resolve().parent/"assets"
web = assets.parents[1]/".study-tools/swiftuiweb"
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        name=urllib.parse.urlsplit(self.path).path.removeprefix('/') or 'index.html'
        match=re.fullmatch(r"runs/([0-9a-f]{24})/([^/]*)",name)
        run=None
        if match:
            run=base/"runs"/match[1]
            name=match[2] or 'preview.html'
            if not (run/'state-route.json').is_file(): return self.send_error(404)
            if name=='index.html' and not (run/'app.wasm').is_file():return self.send_error(404)
        if '/' in name or name.startswith('.'): return self.send_error(404)
        path=root/name
        if run and name in ('app.wasm','preview.html','status.json','screen.png','diagnostic.png'):
            path=run/name
        elif run and name=='route.js': path=assets/name
        elif name in ['closed.html','preview.js','preview.css','lake.svg','dusk.svg','preview.html']: path=assets/name
        elif name in ['LICENSE','THIRD_PARTY_NOTICES.md']: path=web/name
        elif name=='Apache-2.0.txt': path=web/'LICENSES'/name
        elif name=="update-app-icon": path=assets.parents[1]/"ios/Panels/Assets.xcassets/update-app-icon.imageset/icon-192.png"
        elif name in ["avatar.png","felt.css","felt.js"]: path=base/name
        elif name.endswith(".felt"): path=assets.parents[1]/"web/src/lib/avatars/felt"/name
        elif name=='status.json': path=base/name
        elif path.suffix not in ['.js','.css','.wasm','.html']: return self.send_error(404)
        if not path.is_file() or path.is_symlink(): return self.send_error(404)
        self.send_response(200)
        self.send_header('Content-Type',mimetypes.guess_type(name)[0] or 'text/plain; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Content-Security-Policy',"connect-src 'self'; img-src 'self' blob: data:; font-src 'self' data:; media-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; form-action 'none'; base-uri 'self'")
        self.end_headers()
        if name=='index.html':
            state=(run or base)/"status.json"
            build=json.loads(state.read_text())["build"] if state.exists() else "initial"
            tag=('<meta name="build" content="'+html.escape(build)+'">').encode()
            body=path.read_bytes()
            if run:
                plan=html.escape((run/'state-route.json').read_text())
                tag+=f'<meta name="route" content="{plan}"><script defer src="route.js"></script>'.encode()
                body=body.replace(b'<base href="/">',f'<base href="/runs/{run.name}/">'.encode())
            assetsTag=b'<link rel="stylesheet" href="preview.css"><link rel="stylesheet" href="felt.css"><script defer src="felt.js"></script><script defer src="preview.js"></script>'
            self.wfile.write(body.replace(b"<title>SwiftUIWeb",tag+b"<title>Regular Staff | Browser preview").replace(b'</head>',assetsTag+b'</head>'))
        else:
            with path.open('rb') as f: shutil.copyfileobj(f,self.wfile)
ThreadingHTTPServer(('127.0.0.1',48474),Handler).serve_forever()
