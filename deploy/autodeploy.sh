#!/bin/bash
# Run the same guarded path as a manual production deployment.
set -euo pipefail
exec python3 /srv/apps/spotlight-planner/deploy-release.py --auto
