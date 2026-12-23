"""Navigation snapshots for the iPhone simulator fixtures."""

import hashlib
import json


def snapshot(request, installation_id, *, records=(), window_contents=None,
             running_conversations=0, review=0, settled=0, view_id="fixture"):
    windows = []
    for window in request["windows"]:
        members, total, previous, following = (
            window_contents(window) if window_contents else ([], 0, None, None)
        )
        windows.append(
            {
                "window_id": json.dumps([window["section"], window["owner"]]),
                "request": window,
                "members": [{"kind": kind, "id": identity} for kind, identity in members],
                "total": total,
                "previous": previous,
                "next": following,
                "forward_overlap": None,
                "backward_overlap": None,
            }
        )
    content = {
        "records": list(records),
        "windows": windows,
        "counts": {
            "running_conversations": running_conversations,
            "out_claims": 0,
            "review": review,
            "unread": 0,
            "settled": settled,
        },
    }
    version = hashlib.sha256(json.dumps(content, sort_keys=True).encode()).hexdigest()
    return {
        "event": "snapshot",
        "wire_version": 3,
        "projection_version": 8,
        "view_id": view_id,
        "scope_generation": request["scope_generation"],
        "ordering_generation": "fixture",
        "coverage": {
            "scope": "fixture",
            "schema_version": 11,
            "semantics": "attention-knowledge-v11-recap-freshness",
            "epoch": "fixture",
            "revision": "1",
        },
        "content_version": version,
        "mode": "current",
        "authority": {
            "delivery_session_id": "fixture",
            "availability": {"state": "current", "generation": "1", "reason": None},
            "permit": {
                "scope": "fixture",
                "runtime_epoch": "fixture",
                # One installation per run: the phone keeps its Review skips per
                # installation, so a run never sees an earlier run's skips.
                "installation_id": installation_id,
                "generation": "1",
            },
        },
        "content": content,
    }
