"""Boots only this Ticket's simulator, installs fresh, trusts the test root there, runs the walk, shuts it down. Run inside with-heavy-slot."""
import json, os, pathlib, signal, subprocess, sys, time
T = pathlib.Path(__file__).resolve().parents[1]; W = T / "worktree"; C = T / "build-cache"; K = C / "walk"
UDID = (C / "sim-udid").read_text().strip(); RUN = next((C / "DD-walk/Build/Products").glob("PanelsReview_*.xctestrun"))
signal.signal(signal.SIGTERM, lambda *_: sys.exit(143)); procs = []
def sim(*a): return subprocess.run(["xcrun", "simctl", *a], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode
def ready(path, p):
    for _ in range(100):
        if path.exists() and path.read_text(): return json.loads(path.read_text())
        if p.poll() is not None: break
        time.sleep(0.2)
    raise SystemExit(f"{path} never came up")
def test(name, method, env, pre=None):
    out = K / "out" / name; started = time.time()
    code = subprocess.call(["xcodebuild", "test-without-building", "-xctestrun", str(RUN), "-destination", "id=" + UDID, "-resultBundlePath", str(out / "result.xcresult"),
      "-parallel-testing-enabled", "NO", "-collect-test-diagnostics", "never", "-only-testing:PanelsReviewUITests/" + method], env=env, stdout=open(out / "xcodebuild.log", "w"), stderr=subprocess.STDOUT)
    s = json.loads(subprocess.run(["xcrun", "xcresulttool", "get", "test-results", "summary", "--path", str(out / "result.xcresult")], capture_output=True, text=True).stdout or "{}")
    print(f"{name} exit={code} passed={s.get('passedTests')} failed={s.get('failedTests')} skipped={s.get('skippedTests')} secs={time.time()-started:.0f}", flush=True)
    for f in s.get("testFailures", []): print("   ", f.get("testName"), "|", f.get("failureText", "")[:600], flush=True)
    subprocess.run(["xcrun", "xcresulttool", "export", "attachments", "--path", str(out / "result.xcresult"), "--output-path", str(out / "shots")], stdout=subprocess.DEVNULL)
def fresh(name):
    out = K / "out" / name; subprocess.run(["rm", "-rf", str(out)]); out.mkdir(parents=True); sim("uninstall", UDID, "com.khushaljagota.panels"); return out
try:
    sim("boot", UDID); subprocess.run(["xcrun", "simctl", "bootstatus", UDID, "-b"], check=True, stdout=subprocess.DEVNULL)
    sim("keychain", UDID, "add-root-cert", str(K / "ca.pem")); which = sys.argv[1:] or ["link", "walk", "latest", "update", "devices"]
    if "link" in which:
        fresh("link"); test("link", "BatchWalkTests/testLinkDelivery", dict(os.environ))
    if "focus" in which:
        fresh("focus"); log = subprocess.Popen(["xcrun", "simctl", "spawn", UDID, "log", "stream", "--style", "compact", "--predicate", 'eventMessage CONTAINS "WALKWIN"'], stdout=open(K / "out/focus/windows.log", "w")); procs.append(log)
        test("focus", "BatchWalkTests/testFocusAfterCancel", dict(os.environ)); log.terminate(); procs.clear()
    for name, method in [("walk", "testSetupBatchWalk"), ("change", "testChangeOfHome"), ("large", "testLargestText"), ("typed", "testTypedDoors"), ("replies", "testReplies")]:
        if name not in which: continue
        out = fresh(name)
        env = dict(os.environ, PANELS_OFFLINE_DEVICE=UDID, PANELS_OFFLINE_OUTPUT=str(out / "stub"), PANELS_OFFLINE_RECORD_CLIPS="0", PANELS_REACHABILITY_SMOKE="1")
        p = subprocess.Popen([sys.executable, str(W / "ios/scripts/test-offline-simulator.py"), "--server-only"], env=env, stdout=open(out / "stub.log", "w"), stderr=subprocess.STDOUT); procs.append(p)
        port = ready(out / "stub/fixture-ready.json", p)["PANELS_OFFLINE_STUB_URL"].rsplit(":", 1)[1]
        f = subprocess.Popen([sys.executable, str(K / "front.py"), port, str(out), str(W / "ios/scripts")], stdout=open(out / "front.out", "w"), stderr=subprocess.STDOUT); procs.append(f)
        env["TEST_RUNNER_PANELS_WALK_CONTROL"] = ready(out / "front-ready.json", f)["PANELS_WALK_CONTROL"]
        test(name, "BatchWalkTests/" + method, env)
        for q in procs: q.terminate()
        procs.clear()
    for name, script, args, method, extra in [
        ("latest", "test-conversation-simulator.py", ["--review"], "ConversationLatestTests/testLatestAgainstStreamingStub", {}),
        ("update", "test-offline-simulator.py", ["--review"], "UpdateFlowTests", {"PANELS_UPDATES_SMOKE": "1"})]:
        if name not in which: continue
        out = fresh(name)
        env = dict(os.environ, PANELS_OFFLINE_DEVICE=UDID, PANELS_CONVERSATION_DEVICE=UDID, PANELS_CONVERSATION_LANE="Panels t_k2vwx1e3", PANELS_CONVERSATION_BUNDLE="app.panels.ios.pios-batch",
          PANELS_OFFLINE_OUTPUT=str(out / "stub"), PANELS_CONVERSATION_OUTPUT=str(out / "stub"), PANELS_OWNED_UDID=UDID, PANELS_WORK_END=str(time.time() + 1500),
          PANELS_OFFLINE_RECORD_CLIPS="0", PANELS_CONVERSATION_RECORD_CLIPS="0", **extra)
        p = subprocess.Popen([sys.executable, str(W / "ios/scripts" / script), "--server-only", *args], env=env, stdout=open(out / "stub.log", "w"), stderr=subprocess.STDOUT); procs.append(p)
        for k, v in {**extra, **ready(out / "stub/fixture-ready.json", p)}.items(): env["TEST_RUNNER_" + k] = v
        test(name, method, env); p.terminate(); procs.clear()
    if "devices" in which:
        out = fresh("devices")
        env = dict(os.environ, PANELS_PUSH_LANE="Panels t_k2vwx1e3", PANELS_PUSH_TEST_OUTPUT=str(out), PANELS_PUSH_BUNDLE="com.khushaljagota.panels")
        code = subprocess.call([sys.executable, str(W / "ios/scripts/test-notifications-simulator.py"), "--review"], env=env, stdout=open(out / "xcodebuild.log", "w"), stderr=subprocess.STDOUT)
        print(f"devices exit={code}", flush=True)
        subprocess.run(["xcrun", "xcresulttool", "export", "attachments", "--path", str(out / "Notifications.xcresult"), "--output-path", str(out / "shots")], stdout=subprocess.DEVNULL)
finally:
    for q in procs: q.terminate()
    sim("shutdown", UDID)
