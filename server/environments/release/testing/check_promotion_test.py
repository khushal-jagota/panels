"""Exercise the publisher's merge-tree check without granting this test release credentials."""
import io
import json
import unittest
from unittest.mock import patch
import zipfile

import check_promotion
from check_release_page import check
from release_risks import draft


class PromotionTest(unittest.TestCase):
    def test_explicit_choices_only(self):
        for path, expected in [
            ("docs/deployment.md", []),
            ("server/installation/home.test.ts", []),
            ("server/core/database/schema_steps/add.ts", ["linux-upgrade", "mac-upgrade", "server-suite"]),
            ("server/environments/updates/darwin/install.ts", ["mac-upgrade"]),
            ("server/execution_configuration.ts", ["machine-compatibility"]),
            ("server/executor/machine/packaging/launcher_main.ts",
             ["first-install", "mac-join", "mac-signature", "mac-upgrade"]),
            ("web/vite.config.ts", ["web-suite"]),
        ]:
            with self.subTest(path=path):
                self.assertEqual(check_promotion.selection(draft([path, path])), expected)

        self.assertEqual(check_promotion.selection("Release checks: none"), [])
        self.assertEqual(check_promotion.selection(
            "Update paths changed.\r\nRelease checks: mac-upgrade, linux-upgrade\r\n"),
            ["linux-upgrade", "mac-upgrade"])
        for body in [None, "Release checks:", "Release checks: none, first-install",
                     "Release checks: none\nRelease checks: mac-upgrade",
                     "Release checks: mac-upgrade, mac-upgrade", "Release checks: anything"]:
            with self.subTest(body=body), self.assertRaises(ValueError):
                check_promotion.selection(body)

    def test_gate_requires_exact_selection_and_builds(self):
        results = {job: {"result": "success", "outputs": {}} for job in ["linux", "linux-executor", "mac", "inventory"]}
        results["mac"]["outputs"] = {"signature_result": "skipped"}
        for job in ["linux-upgrade", "mac-upgrade", "mac-join", "first-install-linux", "first-install-mac",
                    *check_promotion.COMPATIBILITY, "server-suite", "web-suite"]:
            results[job] = {"result": "skipped"}
        check_promotion.gate([], results)
        with self.assertRaises(ValueError):
            check_promotion.gate(["mac-signature"], results)
        results["mac"]["outputs"]["signature_result"] = "success"
        selected = ["mac-signature", "linux-upgrade"]
        for status in ["failure", "skipped", "cancelled"]:
            results["linux-upgrade"]["result"] = status
            with self.subTest(status=status), self.assertRaises(ValueError):
                check_promotion.gate(selected, results)
        results["linux-upgrade"]["result"] = "success"
        check_promotion.gate(selected, results)
        for job, status in [("web-suite", "success"), ("linux", "skipped")]:
            with self.subTest(job=job), self.assertRaises(ValueError):
                check_promotion.gate(selected, {**results, job: {"result": status}})
        halves = list(check_promotion.COMPATIBILITY)
        both = [*selected, "machine-compatibility"]
        green = {**results, **{half: {"result": "success"} for half in halves}}
        check_promotion.gate(both, green)
        for half in halves:
            for status in ["failure", "skipped", "cancelled"]:
                with self.subTest(half=half, status=status), self.assertRaises(ValueError):
                    check_promotion.gate(both, {**green, half: {"result": status}})

        # A failed Mac first install can retry against attempt one's packages.
        artifacts = [{"id": i, "name": check_promotion.ARTIFACTS[key], "expired": False,
                      "digest": "sha256:" + f"{i:064x}"} for i, key in enumerate(
                          ["app", "build", "linux-executor", "mac", "mac-home", "mac-home-build"], 1)]
        artifacts.append({**artifacts[4], "id": 7})
        results["linux"]["outputs"].update(artifact_id="1", build_artifact_id="2", attempt="1")
        results["linux-executor"]["outputs"].update(artifact_id="3", attempt="1")
        mac = results["mac"]["outputs"]
        mac.update(artifact_id="4", mac_home_artifact_id="5", mac_home_build_artifact_id="6",
                   attempt="1", signature_result="skipped")
        results["linux-upgrade"]["result"] = "skipped"
        for job, files in [("first-install-linux", artifacts[:3]), ("first-install-mac", artifacts[3:6])]:
            tested = {str(a["id"]): a["digest"] for a in files}
            results[job] = {"result": "success", "outputs": {
                "tested": json.dumps(tested), "attempt": "2" if job.endswith("mac") else "1"}}
        check_promotion.gate(["first-install"], results)
        proof = check_promotion.bind_checks(artifacts, ["first-install"], results, "2")
        self.assertEqual(proof["inputs"]["first-install-mac"], [5, 6, 4])
        attempts = proof["attempts"]
        self.assertEqual((attempts["mac"], attempts["first-install-mac"]), ("1", "2"))
        for change in [{"attempt": "3"}, {"mac_home_artifact_id": "7"}]:
            with patch.dict(mac, change), self.assertRaises(ValueError):
                check_promotion.bind_checks(artifacts, ["first-install"], results, "2")
        # A replacement with a valid new ID still lacks a matching first install.
        mac.update(mac_home_artifact_id="7", attempt="3")
        with self.assertRaises(ValueError):
            check_promotion.bind_checks(artifacts, ["first-install"], results, "3")
        with patch.dict(results["first-install-mac"]["outputs"], attempt="3"), self.assertRaises(ValueError):
            check_promotion.bind_checks(artifacts, ["first-install"], results, "3")

    def prove(self, conclusion="success", tree="tree", attempt=2, expired=False, number=9,
              candidate_tree="tree", missing_package=False, replace_app=False, changed_digest=False,
              checks="none", edited=False, missing_history=False):
        pull = {"number": 9, "merged_at": "now", "merge_commit_sha": "merge",
                "body": "Release checks: " + ("web-suite" if edited else checks),
                "base": {"repo": {"full_name": "test/repo"}, "ref": "main"},
                "head": {"sha": "head", "ref": "feature", "repo": {"full_name": "test/repo"}}}
        run = {"id": 51, "run_attempt": 2, "conclusion": conclusion, "pull_requests": [],
               "head_branch": "feature", "head_repository": {"full_name": "test/repo"},
               "path": ".github/workflows/publish-typescript-release.yml"}
        names = check_promotion.ARTIFACTS.copy()
        if checks == "machine-compatibility":
            names.update(check_promotion.COMPATIBILITY)
        artifacts = [{"name": name, "id": i + 20, "expired": missing_package,
                      "digest": "sha256:" + f"{i:064x}"} for i, name in enumerate(names.values())]
        attempts = {"linux": "1", "linux-executor": "1", "mac": "1"}
        inputs = {}
        if checks == "machine-compatibility":
            attempts.update({"machine-compatibility-linux": "1", "machine-compatibility-darwin": "2"})
            inputs = {"machine-compatibility-linux": [23], "machine-compatibility-darwin": [22]}
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, "w") as output:
            output.writestr("qualified.json", json.dumps({
                "source_sha": "a"*40, "tree": tree, "head": "head", "pr": number, "run": "51",
                "attempt": str(attempt), "checks": [] if checks == "none" else [checks],
                "attempts": attempts, "inputs": inputs,
                "artifacts": {k: a["id"] for k, a in zip(names, artifacts)},
                "digests": {k: a["digest"] for k, a in zip(names, artifacts)}}))
        artifacts.append({**artifacts[0], "id": 80})
        if replace_app:
            artifacts[0]["id"] = 99
        if changed_digest:
            artifacts[0]["digest"] = "sha256:" + "f"*64
        if missing_history:
            artifacts.pop(-2)
        results = [
            [pull], {"tree": {"sha": "tree"}}, {"workflow_runs": [run, {**run, "id": 50, "conclusion": "success"}]},
            {"artifacts": [{"name": "qualified-merge-tree-2", "id": 12, "expired": expired}] + artifacts},
            archive.getvalue(), {"tree": {"sha": candidate_tree}},
        ]
        with patch.dict("os.environ", {"GITHUB_REPOSITORY": "test/repo", "GITHUB_SHA": "merge"}), \
             patch.object(check_promotion, "read_api", side_effect=results):
            return check_promotion.main()

    def test_matching_tree_can_publish(self):
        proof = self.prove()
        minimal = proof["artifacts"]
        self.assertEqual(minimal["app"], 20)
        self.assertNotIn("machine-compatibility-linux", minimal)
        approved = {**proof, "pin": "c" * 40}
        pull = {"state": "open", "base": {"ref": "main", "sha": "base"},
                "head": {"sha": "head", "repo": {"full_name": "test/repo"}},
                "merge_commit_sha": proof["source_sha"], "body": "Release checks: none"}
        merge = {"tree": {"sha": "tree"}, "parents": [{"sha": "base"}, {"sha": "head"}]}
        def verify(saved=approved):
            with (patch.object(check_promotion.subprocess, "check_output", return_value="tree"),
                    patch.object(check_promotion, "read_api", side_effect=[pull, merge, {"tree": {"sha": "tree"}}]),
                    patch.object(check_promotion, "qualified", return_value=proof)):
                return check_promotion.verify("test/repo", saved)
        self.assertEqual(verify(), "head")
        for change in [{"attempt": "1"}, {"head": "stale"}, {"checks": ["web-suite"]}, {"digests": {}}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                verify({**approved, **change})
        with patch.dict(merge, tree={"sha": "changed"}), self.assertRaises(ValueError):
            verify()
        historical = self.prove(checks="machine-compatibility")["artifacts"]
        self.assertIn("machine-compatibility-darwin", historical)
        self.assertIn("machine-compatibility-linux", historical)

    def test_a_release_brings_its_own_page_or_says_why_not(self):
        def files(release="2", page=b"new", **card):
            return {"card.json": json.dumps({"release": release, **card}).encode(), "index.html": page, "picture.webp": b"p"}
        before = files(release="1", page=b"old", line="Old.")
        self.assertEqual(check(files(line="New."), before), "Page: New.")
        self.assertEqual(check(files(line="First."), {}), "Page: First.")
        self.assertEqual(check({"card.json": files(no_page="Only repairs.")["card.json"]}, before), "No page: Only repairs.")
        for case in [{}, before, files(page=b"old", line="New."), files(release="1", line="New."), files(),
                     files(line="New.", no_page="Both."), {"card.json": files(line="New.")["card.json"]}]:
            with self.subTest(case=case), self.assertRaises(ValueError):
                check(case, before)

    def test_red_canceled_pending_stale_and_expired_cannot_publish(self):
        for case in [{"conclusion": "failure"}, {"conclusion": "cancelled"}, {"conclusion": None},
                     {"tree": "different"}, {"attempt": 1}, {"expired": True}, {"number": 8},
                     {"candidate_tree":"other"}, {"missing_package":True},{"replace_app":True},
                     {"edited": True}, {"changed_digest": True},
                     {"checks": "machine-compatibility", "missing_history": True}]:
            with self.subTest(case=case), self.assertRaises(ValueError):
                self.prove(**case)


if __name__ == "__main__":
    unittest.main()
