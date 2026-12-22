"""Two fictional HTTPS homes in front of the existing loopback stub. Each keeps its own list of phones,
and answers a removed phone as server/devices and server/live_updates do: HTTP 410 device_removed, live close 4004."""
import http.client, http.server, json, os, pathlib, socket, ssl, struct, sys, threading, time
HERE = pathlib.Path(__file__).parent; UP = int(sys.argv[1]); OUT = pathlib.Path(sys.argv[2])
sys.path.insert(0, sys.argv[3]); import live_socket_stub as live
lock = threading.RLock(); log = open(OUT / "front.log", "a", buffering=1); t0 = time.time()
class Home:
    def __init__(s, host, label): s.host, s.label, s.seen, s.removed, s.down, s.sockets, s.port, s.ash, s.tokens, s.old, s.sends = host, label, {}, set(), False, {}, 0, True, set(), False, []
homes = {"fern": Home("fern-mac.localhost", "Fern's Mac"), "birch": Home("birch-mac.localhost", "Birch Mac mini")}
def note(home, text): log.write(f"{time.time()-t0:7.1f} {home.host} {text}\n")
def handler(home):
    class H(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        def log_message(s, *a): pass
        def answer(s, value, status=200):
            data = json.dumps(value).encode(); s.send_response(status); s.send_header("Content-Type", "application/json")
            s.send_header("Content-Length", str(len(data))); s.end_headers(); s.wfile.write(data)
        def phone(s):
            raw = s.headers.get("X-Panels-Client"); return json.loads(raw) if raw else None
        def go(s):
            if home.down: s.close_connection = True; s.connection.close(); return
            path = s.path.split("?")[0]; phone = s.phone(); ident = phone and phone.get("device_id")
            length = int(s.headers.get("Content-Length") or 0); body = s.rfile.read(length) if length else None
            if ident:
                with lock:
                    if ident not in home.seen: note(home, f"new phone {ident} {phone.get('name')}")
                    home.seen.setdefault(ident, dict(name=phone.get("name"), at=time.time(), requests=0)); home.seen[ident]["requests"] += 1
            if path == live.PATH: return s.live(ident)
            if ident in home.removed:
                note(home, f"410 {s.command} {path} {ident}")
                return s.answer(dict(error=dict(code="device_removed", message="This device was removed from your Regular Staff.", detail={})), 410)
            if path == "/api/meta": note(home, "meta"); return s.answer(dict(app="panels") if home.old else dict(app="panels", ios_home_compatibility_level=2))
            if path.endswith("/send") and s.command == "POST":
                sent = json.loads(body); home.sends.append([path, sent.get("conversation_id"), "".join(x.get("text") or "" for x in sent["content"])]); note(home, f"SEND {home.sends[-1]}")
                return s.answer(dict(conversation_id=sent.get("conversation_id") or "c_new", fate="started"))
            if path.endswith("/view/receipts"): return s.answer(dict(receipts=[]))
            if path == "/api/notifications/settings": return s.answer(dict(subjects=[]))
            if path == "/api/notifications/apns/devices":
                token = json.loads(body)["device_token"]; held = token in home.tokens
                (home.tokens.add if s.command == "PUT" else home.tokens.discard)(token); note(home, f"{s.command} token {token} {ident}")
                return s.answer(dict(registered=True, registration_version=1) if s.command == "PUT" else dict(removed=held))
            if path == "/api/notifications/apns/live-activity": return s.answer(dict(registered=True, applied=True, generation=0))
            if path == "/api/devices/desktop/ash-mac" and s.command == "DELETE":
                home.ash = False; note(home, "phone removed Ash's MacBook"); return s.answer(dict(removed=True))
            if path == "/api/devices":
                now = int(time.time())
                return s.answer(dict(home=dict(name=home.label, icon="desktop"), devices=[
                    dict(kind="ios", device_id=ident, name=phone.get("name"), added_at=now, last_used_at=now, this_device=True),
                    dict(kind="desktop", device_id="ash-mac", name="Ash's MacBook", added_at=now-900000, last_used_at=now-7200, this_device=False)][:2 if home.ash else 1]))
            up = http.client.HTTPConnection("127.0.0.1", UP, timeout=30)
            try:
                up.request(s.command, s.path, body, {k: v for k, v in s.headers.items() if k.lower() not in ("host", "connection", "accept-encoding")})
                r = up.getresponse(); data = r.read()
            except OSError: s.close_connection = True; s.connection.close(); return
            s.send_response(r.status)
            for k, v in r.getheaders():
                if k.lower() not in ("content-length", "connection", "transfer-encoding", "date", "server"): s.send_header(k, v)
            s.send_header("Content-Length", str(len(data))); s.end_headers(); s.wfile.write(data)
        def live(s, ident):
            s.close_connection = True
            if ident in home.removed:
                note(home, f"live close 4004 {ident}")
                key = s.headers["Sec-WebSocket-Key"]; import base64, hashlib
                ok = base64.b64encode(hashlib.sha1((key + live.GUID).encode()).digest()).decode()
                s.wfile.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + ok + "\r\n\r\n").encode())
                s.wfile.write(live._frame(8, struct.pack(">H", 4004))); s.wfile.flush(); time.sleep(1); return
            up = socket.create_connection(("127.0.0.1", UP))
            head = f"GET {s.path} HTTP/1.1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in s.headers.items()) + "\r\n"
            up.sendall(head.encode()); done = threading.Event(); wl = threading.Lock()
            home.sockets[done] = (ident, s, wl)
            def upward():
                try:
                    while (d := s.connection.recv(65536)): up.sendall(d)
                except OSError: pass
                done.set()
                try: up.shutdown(socket.SHUT_RDWR)
                except OSError: pass
            threading.Thread(target=upward, daemon=True).start()
            try:
                while not done.is_set() and (d := up.recv(65536)):
                    with wl: s.wfile.write(d); s.wfile.flush()
            except OSError: pass
            home.sockets.pop(done, None); done.set(); up.close()
        do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = go
    return H
class TLS(http.server.ThreadingHTTPServer):
    daemon_threads = True
    def finish_request(s, request, addr):
        try: conn = ctx.wrap_socket(request, server_side=True)
        except (ssl.SSLError, OSError): return
        s.RequestHandlerClass(conn, addr, s)
    def handle_error(s, *a): pass
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain(HERE / "chain.pem", HERE / "leaf.key"); ctx.set_alpn_protocols(["http/1.1"])
def listen(h):
    h.server = TLS(("127.0.0.1", h.port), handler(h)); h.port = h.server.server_port; threading.Thread(target=h.server.serve_forever, daemon=True).start()
for h in homes.values(): listen(h)
def hang_up(home, frame):
    for ident, s, wl in list(home.sockets.values()):
        try:
            with wl:
                if frame: s.wfile.write(live._frame(8, struct.pack(">H", 4004))); s.wfile.flush()
                else: s.connection.shutdown(socket.SHUT_RDWR)
        except OSError: pass
class Control(http.server.BaseHTTPRequestHandler):
    def log_message(s, *a): pass
    def do_GET(s):
        _, name, action = s.path.split("/"); home = homes[name]
        if action == "remove":
            with lock: home.removed |= set(home.seen); home.tokens.clear()
            note(home, f"REMOVE {sorted(home.removed)}"); hang_up(home, True)
        elif action == "up2": home.old = False
        elif action == "old": home.old = True; note(home, "OLD")
        elif action.startswith("push-"):
            f = OUT / (name + "-" + action + ".apns")
            f.write_text(json.dumps(dict(aps={"alert": dict(title="Chief of Staff", body=home.label + " " + action), "sound": "default", "category": "PANELS_MESSAGE_REPLY"},
                server_url=f"https://{home.host}:{home.port}", route="/#/agents/chief-of-staff", reply=dict(conversation_id="c_original", message_id="c_original:" + action, recipient_kind="chief", recipient_id="chief"))))
            import subprocess; q = subprocess.run(["xcrun", "simctl", "push", (HERE.parent / "sim-udid").read_text().strip(), "com.khushaljagota.panels", str(f)], capture_output=True, text=True); note(home, f"PUSH {action} {q.returncode} {q.stdout}{q.stderr}")
        elif action == "down": home.down = True; note(home, "DOWN"); home.server.shutdown(); home.server.server_close(); hang_up(home, False)
        elif action == "up": home.down = False; listen(home); note(home, "UP")
        data = json.dumps(dict(origin=f"https://{home.host}:{home.port}", phones=home.seen, removed=sorted(home.removed), tokens=len(home.tokens), sends=home.sends)).encode()
        s.send_response(200); s.send_header("Content-Length", str(len(data))); s.end_headers(); s.wfile.write(data)
c = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Control)
(OUT / "front-ready.json").write_text(json.dumps(dict(PANELS_WALK_CONTROL=f"http://127.0.0.1:{c.server_port}")))
c.serve_forever()
