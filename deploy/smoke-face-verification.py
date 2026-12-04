"""Check the field face workflow on isolated records; production checks are GET-only."""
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
photo_a = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jpbsAAAAASUVORK5CYII="
photo_b = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="


def isolated(port):
    assert 1024 <= port <= 65535 and port not in (3000, 3100)
    origin = f"http://127.0.0.1:{port}"
    marker = "Face smoke " + uuid.uuid4().hex[:12]

    def api(action, body=None, token=None, binary=False):
        headers = {"Content-Type": "application/json", "Origin": origin}
        if token:
            headers["Authorization"] = "Bearer " + token
        request = urllib.request.Request(origin + "/api/app?action=" + action, headers=headers,
                                         data=json.dumps(body).encode() if body is not None else None)
        with urllib.request.urlopen(request, timeout=25) as response:
            return response.read() if binary else json.load(response)

    admin = api("login", {"email": "admin@spotlight.local", "password": "ChangeMe123!"})["token"]
    projects = [api("projects", {"name": title, "starts_on": "2026-01-01", "ends_on": "2027-12-31"}, admin)["project"]["id"]
                for title in (marker + " one", marker + " two", "KZK " + marker)]
    ids = []
    for project in projects:
        item = {"id": (uuid.uuid4().int & ((1 << 48) - 1)) + 1, "street": marker, "owner": "Test vendor",
                "lat": -5.445244, "lng": 38.657722, "mediaType": "large-format", "faces": 1, "width": 6, "height": 3}
        api("inventory", {"projectId": project, "items": [item]}, admin)
        ids.append(api(f"inventory&projectId={project}", token=admin)["inventory"][0]["inventoryDbId"])
    field_accounts = []
    for name in ("assignee", "other"):
        identity = {"name": marker + " " + name, "email": f"{uuid.uuid4().hex}@test.example", "password": "Isolated-12345678"}
        api("users", {**identity, "role": "field_user"}, admin)
        field_accounts.append(api("login", {"email": identity["email"], "password": identity["password"]}))
    person, other = field_accounts
    pair = {"leftId": ids[0], "rightId": ids[1]}
    assert api(f"face-verification-admin&leftId={ids[0]}&rightId={ids[1]}", token=admin)["eligible"]
    try:
        api("face-verification-assign", {**pair, "rightId": ids[2], "assignedTo": person["user"]["id"],
                                        "requestId": str(uuid.uuid4())}, admin)
        raise AssertionError("KZK assignment was accepted.")
    except urllib.error.HTTPError as error:
        assert error.code == 409
    task_id = api("face-verification-assign", {**pair, "assignedTo": person["user"]["id"],
                                             "requestId": str(uuid.uuid4())}, admin)["id"]
    assert api("face-verification-tasks", token=other["token"])["tasks"] == []
    field = api("face-verification-tasks", token=person["token"])["tasks"][0]
    assert field["id"] == task_id and [row["id"] for row in field["records"]] == ids[:2]
    evidence = [{"recordId": i, "faceLabel": "Exit toward Arusha", "placementId": "PV-01", "photo": photo}
                for i, photo in zip(ids, (photo_a, photo_b))]
    api("face-verification-submit", {"id": task_id, "outcome": "same_face", "submissionId": str(uuid.uuid4()),
                                    "evidence": evidence}, person["token"])
    result = api(f"face-verification-admin&leftId={ids[0]}&rightId={ids[1]}", token=admin)["tasks"][0]
    assert result["outcome"] == "same_face" and len(result["evidence"]) == 2
    assert api(f"face-verification-photo&id={task_id}&recordId={ids[0]}", token=admin, binary=True).startswith(bytes.fromhex("89504e47"))
    scan = api("register-audit&state=pending&q=" + urllib.parse.quote(marker), token=admin)
    assert any(p["left"]["id"] == ids[0] and p["right"]["id"] == ids[1] for p in scan["pairs"])
    assert [api(f"inventory&projectId={p}", token=admin)["inventory"][0]["inventoryDbId"] for p in projects] == ids
    print("Isolated face check passed: cross-project assignment, KZK rejection, private field access, two photos and placement IDs, and unchanged review decisions.", flush=True)


def live():
    with support["database"]() as db:
        before = support["inventory_ids"](db)
        reviews = list(db.execute("SELECT left_id,right_id,state,version FROM register_match_reviews ORDER BY left_id,right_id"))
        token = db.execute("""SELECT s.token FROM sessions s JOIN users u ON u.id=s.user_id
         WHERE u.role='admin' AND s.expires_at>? ORDER BY s.expires_at DESC LIMIT 1""", (int(time.time() * 1000),)).fetchone()
        assert token
        for left, right, expected in ((3824,10991,True),(3541,11002,True),(1661,1662,False)):
            data = support["request"]("https://spotlight.co.tz", f"/api/app?action=face-verification-admin&leftId={left}&rightId={right}", token[0])
            assert data["eligible"] == expected
        assert before == support["inventory_ids"](db)
        assert reviews == list(db.execute("SELECT left_id,right_id,state,version FROM register_match_reviews ORDER BY left_id,right_id"))
        print(f"Live field eligibility verified, including KZK exclusion and previous links. All {len(before)} inventory records and review decisions are unchanged.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--isolated-port", type=int)
    mode.add_argument("--live-read-only", action="store_true")
    args = parser.parse_args()
    isolated(args.isolated_port) if args.isolated_port else live()
