"""Exercise one synthetic merge only on a fresh isolated container; live check is read-only."""
import argparse
import json
import runpy
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

support = runpy.run_path(str(Path(__file__).with_name("smoke-register.py")))


def isolated(port):
    assert isinstance(port, int) and 1024 <= port <= 65535 and port not in (3000, 3100)
    origin = f"http://127.0.0.1:{port}"

    def api(action, body=None):
        headers = {"Cookie": cookie, "Content-Type": "application/json", "Origin": origin}
        request = urllib.request.Request(origin + "/api/app?action=" + action, headers=headers,
                                         data=json.dumps(body).encode() if body is not None else None)
        with urllib.request.urlopen(request, timeout=25) as response:
            return json.load(response), response.headers.get("Set-Cookie")

    cookie = ""
    _, header = api("login", {"email": "admin@spotlight.local", "password": "ChangeMe123!"})
    cookie = header.split(";", 1)[0]
    assert cookie.startswith("kmk_session=")
    marker = "Merge smoke " + uuid.uuid4().hex[:12]
    projects = [
        api("projects", {"name": marker + f" project {i}", "starts_on": "2026-01-01", "ends_on": "2027-12-31"})[0]["project"]["id"]
        for i in range(2)
    ]
    inventory = []
    for i, project_id in enumerate(projects):
        item = {"id": (uuid.uuid4().int & ((1 << 48) - 1)) + 1, "street": marker, "owner": "Isolated test vendor",
                "lat": -5.445566, "lng": 38.667744, "mediaType": "large-format", "faces": 1, "width": 6, "height": 3}
        api("inventory", {"projectId": project_id, "items": [item]})
        inventory.extend(api(f"inventory&projectId={project_id}")[0]["inventory"])
    assert len(inventory) == 2
    left, right = sorted(row["inventoryDbId"] for row in inventory)
    scan = api("register-audit&q=" + urllib.parse.quote(marker))[0]
    assert len(scan["pairs"]) == 1
    ids = {"leftId": left, "rightId": right, "version": 0}
    dismissed, _ = api("register-review-decision", {**ids, "decision": "dismissed"})
    assert api("register-audit&state=dismissed&q=" + urllib.parse.quote(marker))[0]["totalPairs"] == 1
    reopened, _ = api("register-review-decision", {**ids, "version": dismissed["version"], "decision": "pending"})
    review, _ = api("register-review-decision", {**ids, "version": reopened["version"], "decision": "approved"})
    assert len(api(f"inventory&projectId={projects[1]}")[0]["inventory"]) == 1
    selection = {**ids, "version": review["version"], "keepId": left}
    preview, _ = api("register-merge-preview", selection)
    assert preview["addedProjects"] == 1 and not preview["blockers"]
    request_id = str(uuid.uuid4())
    request = {**selection, "fingerprint": preview["fingerprint"], "requestId": request_id}
    try:
        api("register-merge-confirm", {**request, "confirmation": "yes"})
        raise AssertionError("Unconfirmed merge was accepted.")
    except urllib.error.HTTPError as error:
        assert error.code == 400
    assert api(f"inventory&projectId={projects[1]}")[0]["inventory"][0]["inventoryDbId"] == right
    result, _ = api("register-merge-confirm", {**request, "confirmation": preview["confirmation"]})
    assert result["keepId"] == left and result["retireId"] == right
    assert api(f"inventory&projectId={projects[1]}")[0]["inventory"][0]["inventoryDbId"] == left
    assert api("register-audit&state=merged&q=" + urllib.parse.quote(marker))[0]["totalPairs"] == 1
    print("Isolated merge checks passed: dismiss, reopen, approve, preview, reject missing confirmation, archive and retain both project links.", flush=True)


def live():
    with support["database"]() as db:
        before = support["inventory_ids"](db)
        session = db.execute("""SELECT s.token FROM sessions s JOIN users u ON u.id=s.user_id
          WHERE u.role='admin' AND s.expires_at>? ORDER BY s.expires_at DESC LIMIT 1""", (int(time.time() * 1000),)).fetchone()
        assert session
        request = support["request"]
        for status in ("pending", "approved", "dismissed", "merged"):
            data = request("https://spotlight.co.tz", "/api/app?action=register-audit&state=" + status, session[0])
            assert data["scanned"] == len(before)
            assert data["totalPairs"] == data["statusCounts"][status]
            assert all(pair["decision"]["state"] == status for pair in data["pairs"])
        assert support["inventory_ids"](db) == before
        print(f"Live review queues verified. All {len(before)} inventory IDs remain unchanged; no live pair was acted on.", flush=True)


if __name__ == "__main__":
    options = argparse.ArgumentParser()
    mode = options.add_mutually_exclusive_group(required=True)
    mode.add_argument("--isolated-port", type=int)
    mode.add_argument("--live-read-only", action="store_true")
    args = options.parse_args()
    isolated(args.isolated_port) if args.isolated_port else live()
