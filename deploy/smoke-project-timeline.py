"""Verify campaign windows and preserve production flight rows and links during release."""
import argparse
import json
import runpy
import time
from pathlib import Path

support = runpy.run_path(str(Path(__file__).with_name("smoke-register.py")))

WINDOWS = {
    5: ("2026-08-02", "2026-08-14", "historical"),
    24: ("2026-02-28", "2026-03-09", "historical"),
    25: ("2026-09", "2026-10-29", "historical"),
    26: ("2024-11-01", "2024-11-10", "historical"),
    27: (None, None, "in-production"),
}


def operational_state(db):
    return {
        "schedules": [list(r) for r in db.execute("SELECT * FROM flight_schedules ORDER BY id")],
        "links": [list(r) for r in db.execute("""SELECT id,COALESCE(json_extract(data,'$.projectId'),1) FROM inventory
            UNION SELECT inventory_id,project_id FROM inventory_projects ORDER BY 1,2""")],
        "reviews": [list(r) for r in db.execute("SELECT left_id,right_id,state,version FROM register_match_reviews ORDER BY 1,2")],
    }


def verify(db, baseline):
    windows = {r[0]: tuple(r)[1:] for r in db.execute(
        "SELECT project_id,starts_on,ends_on,phase FROM project_flight_windows")}
    assert all(windows[project_id] == expected for project_id, expected in WINDOWS.items())
    token = db.execute("""SELECT s.token FROM sessions s JOIN users u ON u.id=s.user_id
        WHERE u.role='admin' AND s.expires_at>? ORDER BY s.expires_at DESC LIMIT 1""", (int(time.time() * 1000),)).fetchone()
    assert token
    for project_id, expected in WINDOWS.items():
        inventory_id, = db.execute("""SELECT i.id FROM inventory i
         LEFT JOIN flight_schedules f ON f.project_id=? AND f.asset_id=json_extract(i.data,'$.id')
         WHERE COALESCE(json_extract(i.data,'$.projectId'),1)=?
          OR EXISTS(SELECT 1 FROM inventory_projects ip WHERE ip.project_id=? AND ip.inventory_id=i.id)
         ORDER BY CASE f.flight_status WHEN 'flighted' THEN 0 ELSE 1 END, i.id LIMIT 1""",
         (project_id, project_id, project_id)).fetchone()
        history = support["request"]("https://spotlight.co.tz",
            f"/api/app?action=billboard-flight-history&projectId={project_id}&inventoryId={inventory_id}", token[0])
        entry = next(r for r in history["projectTimeline"] if r["id"] == project_id)
        assert (entry["startsOn"], entry["endsOn"], entry["phase"]) == expected
        if project_id == 27:
            assert entry["flightStatus"] == "flighted" and history["latestProjectId"] == project_id
    after = operational_state(db)
    assert after == baseline, "Flight rows, existing project links or match decisions changed; investigate before promotion."
    samia = db.execute("SELECT count(*) FROM flight_schedules WHERE project_id=27 AND flight_status='flighted'").fetchone()[0]
    print(f"All five campaign windows verified through the live history API. "
          f"All {len(after['schedules'])} flight schedules, {len(after['links'])} billboard project links, "
          f"and match decisions unchanged; {samia} Samia flighted schedules retained.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--snapshot", type=Path)
    mode.add_argument("--verify", type=Path)
    args = parser.parse_args()
    with support["database"]() as db:
        if args.snapshot:
            with args.snapshot.open("x") as f:
                args.snapshot.chmod(0o600)
                json.dump(operational_state(db), f)
        else:
            verify(db, json.loads(args.verify.read_text()))
