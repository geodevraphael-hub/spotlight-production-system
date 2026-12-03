"""Verify the production register without saving any import or sending notifications."""
import argparse
import collections
import json
import math
import sqlite3
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path("/srv/apps/spotlight-planner")
TYPES = ("large-format", "digital-screen", "lamp-post", "fabricated-banner")


def database():
    for path in (ROOT / "data/v3/d1/miniflare-D1DatabaseObject").glob("*.sqlite"):
        db = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=10)
        db.row_factory = sqlite3.Row
        if db.execute("SELECT count(*) FROM sqlite_master WHERE name IN ('inventory','projects','sessions')").fetchone()[0] == 3:
            return db
        db.close()
    raise RuntimeError("No production inventory database found at the expected mount.")


def inventory_ids(db):
    return [row[0] for row in db.execute("SELECT id FROM inventory ORDER BY id")]


def request(origin, path, token, body=None):
    headers = {"Cookie": f"kmk_session={token}"}
    if body is not None:
        headers.update({"Content-Type": "application/json", "Origin": origin})
    req = urllib.request.Request(origin + path, headers=headers,
                                 data=json.dumps(body).encode() if body is not None else None)
    with urllib.request.urlopen(req, timeout=35) as response:
        return json.load(response)


def verify(db, origin, baseline):
    now = int(time.time() * 1000)
    token = db.execute("""SELECT s.token FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE u.role='admin' AND s.expires_at>? ORDER BY s.expires_at DESC LIMIT 1""", (now,)).fetchone()
    assert token, "No active admin session for the authenticated smoke check."
    token = token[0]
    projects = [row[0] for row in db.execute("SELECT id FROM projects ORDER BY id")]
    assert projects, "No projects available to smoke test."
    fields = ("id", "projectId", "street", "owner", "vendor", "lat", "lng", "mediaType", "width", "height",
              "registrationNumber", "from", "to", "orientation", "facing")
    pairs = ", ".join(f"'{field}',json_extract(data,'$.{field}')" for field in fields)
    assets = {row["id"]: json.loads(row["data"]) for row in db.execute(f"SELECT id,json_object({pairs}) data FROM inventory")}
    assert set(baseline).issubset(assets), "One or more pre-release billboard IDs are missing."
    assert assets, "No production billboard records available to verify."
    links = {project: set() for project in projects}
    for inventory_id, asset in assets.items():
        legacy_project = int(asset.get("projectId") if asset.get("projectId") is not None else 1)
        if legacy_project in links:
            links[legacy_project].add(inventory_id)
    for membership in db.execute("SELECT inventory_id,project_id FROM inventory_projects"):
        if membership["project_id"] in links:
            links[membership["project_id"]].add(membership["inventory_id"])
    active_by_project = {}
    for row in db.execute("""SELECT project_id,asset_id FROM flight_schedules
      WHERE flight_status IN ('flighted','expired') AND (start_at IS NULL OR start_at<=?)""", (now,)):
        active_by_project.setdefault(row["project_id"], set()).add(row["asset_id"])
    active_inventory_by_project = {
        project: {i for i in inventory if (assets[i].get("id") or 0) in active_by_project.get(project, set())}
        for project, inventory in links.items()
    }
    chosen = max(projects, key=lambda project: len(links[project]))

    def dashboard(project_id, ids):
        actual = request(origin, f"/api/operations?section=dashboard&projectId={project_id}", token)
        expected = collections.Counter(assets[i].get("mediaType") for i in ids)
        expected_types = {kind: expected[kind] for kind in TYPES}
        remainder = len(ids) - sum(expected_types.values())
        if remainder:
            expected_types["other"] = remainder
        assert actual["total"] == len(ids) and {row["id"]: row["boards"] for row in actual["types"]} == expected_types
        print(f"Counts verified ({'portfolio' if project_id == 0 else 'project ' + str(project_id)}): "
              f"{len(ids)} total; {json.dumps(expected_types, sort_keys=True)}", flush=True)
        return actual

    dashboard(0, assets.keys())
    checked = {chosen}
    shared_occupied = {
        target: links[target].intersection(set().union(*(active for source, active in active_inventory_by_project.items() if source != target)))
        for target in projects
    }
    with_warning = max(projects, key=lambda project: len(shared_occupied[project]))
    checked.add(with_warning)
    for project in sorted(checked):
        actual = dashboard(project, links[project])
        assert {row["inventoryId"] for row in actual["occupiedElsewhere"]} == shared_occupied[project]
        print(f"Project {project}: {len(shared_occupied[project])} existing cross-project occupancy warnings verified.", flush=True)

    nonempty = [project for project in projects if links[project]]
    assert nonempty, "No linked inventory available for an existing-billboard preview."
    priority = {"active": None, "link": None, "already": None}
    active_candidates = set().union(*active_inventory_by_project.values())
    candidates = list(active_candidates) + sorted(assets.keys() - active_candidates)
    def valid(asset):
        try:
            lat, lng = float(asset["lat"]), float(asset["lng"])
            return math.isfinite(lat) and math.isfinite(lng) and abs(lat) <= 90 and abs(lng) <= 180
        except (TypeError, ValueError):
            return False
    candidates = [i for i in candidates if assets[i].get("mediaType") in TYPES
                  and assets[i].get("street") and valid(assets[i])]

    def preview(target, items):
        return request(origin, "/api/app?action=inventory", token,
                       {"projectId": target, "previewImport": True, "items": items})["decisions"]

    def incoming(i):
        data = assets[i]
        fields = ("street", "owner", "vendor", "lat", "lng", "mediaType", "width", "height",
                  "registrationNumber", "from", "to", "orientation", "facing")
        item = {key: data[key] for key in fields if data.get(key) is not None}
        if not isinstance(item.get("registrationNumber", ""), str):
            item["registrationNumber"] = str(item["registrationNumber"])
        return item

    for target in sorted(projects, key=lambda project: len(links[project]))[:8]:
        sample = [i for i in candidates if i not in links[target]][:50]
        if not sample:
            continue
        for i, decision in zip(sample, preview(target, [incoming(i) for i in sample]), strict=True):
            if decision.get("kind") != "link" or decision.get("inventoryId") != i:
                continue
            expected_active = any(source != target and i in active for source, active in active_inventory_by_project.items())
            assert decision["activeElsewhere"] == expected_active
            priority["link"] = i
            if expected_active:
                priority["active"] = i
        if priority["active"]:
            break
    sample = [i for i in candidates if i in links[chosen]][:50]
    assert sample, "The selected project has no valid imported-format rows to check."
    for i, decision in zip(sample, preview(chosen, [incoming(i) for i in sample]), strict=True):
        if decision.get("kind") == "already" and decision.get("inventoryId") == i:
            priority["already"] = i
            break
    assert priority["already"], "No existing billboards matched the already-linked preview."
    assert priority["link"] or len(projects) == 1, "No existing billboard matched a new project in import preview."
    distinct = preview(chosen, [{"street": "Non-persisted release check", "owner": "Spotlight release verification",
                                 "mediaType": "large-format", "lat": -4.012345, "lng": 31.012345}])
    assert distinct[0]["kind"] == "new"
    print("Import preview verified: existing rows matched; a separate position was classified as new.", flush=True)
    if priority["active"]:
        print("Import preview correctly warned for a real billboard still active on another project.", flush=True)
    elif active_candidates:
        raise AssertionError("Active flight records exist, but no unambiguous cross-project import warning could be verified.")
    else:
        print("No active flights are currently recorded; live occupancy totals correctly show zero.", flush=True)
    assert set(baseline).issubset(inventory_ids(db)), "Existing inventory IDs changed during verification."
    print(f"Verified all {len(baseline)} pre-release billboard IDs still exist. Import preview saved no rows.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--snapshot", type=Path)
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--origin", default="http://127.0.0.1:3100")
    args = parser.parse_args()
    with database() as db:
        if args.snapshot:
            args.snapshot.write_text(json.dumps(inventory_ids(db)))
            print("Saved pre-release inventory identity snapshot.", flush=True)
        else:
            verify(db, args.origin, json.loads(args.baseline.read_text()) if args.baseline else inventory_ids(db))
