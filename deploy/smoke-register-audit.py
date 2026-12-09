"""Read-only production verification of the administrator's duplicate review."""
import json
import runpy
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

support = runpy.run_path(str(Path(__file__).with_name("smoke-register.py")))
origin = "https://spotlight.co.tz"
list_path = "/api/app?action=register-audit"
detail_path = "/api/app?action=register-audit-detail"

with support["database"]() as db:
    before = support["inventory_ids"](db)
    baseline = set(json.loads(Path(sys.argv[1]).read_text())) if len(sys.argv) > 1 else set(before)
    assert baseline.issubset(before)
    token = db.execute("""SELECT s.token FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE u.role='admin' AND s.expires_at>? ORDER BY s.expires_at DESC LIMIT 1""", (int(time.time() * 1000),)).fetchone()
    assert token, "No active administrator session is available for verification."
    token = token[0]
    request = support["request"]
    audit = request(origin, list_path + "&fresh=1", token)
    assert audit["scanned"] == len(before)
    assert sum(audit["tiersCount"].values()) == audit["totalPairs"]
    assert 0 <= audit["flaggedRecords"] <= len(before)
    assert len(audit["pairs"]) == min(20, audit["totalPairs"])
    pairs = audit["pairs"]
    if pairs:
        for pair in pairs[:2]:
            assert pair["left"]["id"] != pair["right"]["id"]
            for side in (pair["left"], pair["right"]):
                assert side["id"] in baseline
                detail = request(origin, detail_path + f"&id={side['id']}", token)
                assert detail["record"]["id"] == side["id"]
                assert detail["record"]["vendor"] == side["vendor"]
                assert {p["projectId"] for p in detail["projects"] if p["current"]} == {p["id"] for p in side["projects"]}
                assert isinstance(detail["events"], list) and isinstance(detail["schedules"], list)
                assert all("startAt" in item and "endAt" in item for item in detail["schedules"])
        print(f"Validated comparison details and flight-history fields for {min(2,len(pairs))*2} records.", flush=True)
    if audit["pageCount"] > 1:
        next_page = request(origin, list_path + "&page=1", token)
        keys = lambda rows: {(row["left"]["id"], row["right"]["id"]) for row in rows}
        assert next_page["page"] == 1
        assert keys(pairs).isdisjoint(keys(next_page["pairs"]))
    for path in (list_path, detail_path + f"&id={before[0]}"):
        try:
            urllib.request.urlopen(origin + path, timeout=15).close()
            raise AssertionError("An unauthenticated request was accepted.")
        except urllib.error.HTTPError as error:
            assert error.code == 401
    assert support["inventory_ids"](db) == before, "The register changed during the read-only check."
    print(json.dumps({key: audit[key] for key in ("scanned", "flaggedRecords", "unlocated", "totalPairs", "tiersCount")}), flush=True)
    print(f"Duplicate review passed. All {len(before)} inventory IDs remain unchanged.", flush=True)
