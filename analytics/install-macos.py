"""Install a per-user LaunchAgent from this checkout. Keep credentials outside git."""
from pathlib import Path
import json
import os
import plistlib
import shutil
import subprocess
import time
import urllib.request

os.umask(0o077)
project = Path(__file__).resolve().parent.parent
base = Path.home() / "Library/Application Support/SecondOpinion"
label = "app.second-opinion.analytics"
domain = "gui/" + str(os.getuid())
plist = Path.home() / "Library/LaunchAgents" / (label + ".plist")
node = shutil.which("node")
if not node or not (project / "node_modules/zod/package.json").is_file():
    raise SystemExit("Install Node 26 and run npm ci --ignore-scripts first")
app = base / "app"
(app / "analytics").mkdir(parents=True, exist_ok=True)
for name in ("index.html", "dashboard.js", "dashboard.css", "server.mjs"):
    shutil.copyfile(project / "analytics" / name, app / "analytics" / name)
shutil.copyfile(project / "metrics.ts", app / "metrics.ts")
shutil.copytree(project / "node_modules/zod", app / "node_modules/zod", dirs_exist_ok=True)
plist.parent.mkdir(exist_ok=True)
settings = {
    "Label": label,
    "ProgramArguments": [node, str(app / "analytics/server.mjs")],
    "RunAtLoad": True,
    "KeepAlive": True,
    "ThrottleInterval": 15,
    "ProcessType": "Background",
    "StandardErrorPath": str(base / "service.log")
}
service = domain + "/" + label
active = subprocess.run(["launchctl", "print", service], capture_output=True).returncode == 0
old = plistlib.loads(plist.read_bytes()) if plist.exists() else {}
if (old or active) and old.get("ProgramArguments", [None])[-1] != settings["ProgramArguments"][-1]:
    raise SystemExit("Unexpected LaunchAgent path")
if old == settings and active:
    subprocess.run(["launchctl", "kickstart", "-k", service], check=True)
else:
    if active:
        subprocess.run(["launchctl", "bootout", service], check=True)
    plist.write_bytes(plistlib.dumps(settings))
    for delay in (0.25, 0.5, 1, 2, 3):
        time.sleep(delay)
        attempt = subprocess.run(["launchctl", "bootstrap", domain, str(plist)], capture_output=True)
        if attempt.returncode == 0:
            break
    else:
        raise SystemExit("LaunchAgent bootstrap failed. Check the user domain and service.log")
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
for attempt in range(50):
    time.sleep(0.2)
    try:
        key = (base / "data/dashboard.key").read_text()
        req = urllib.request.Request("http://127.0.0.1:47821/v1/summary",
                                     headers={"Authorization": "Bearer " + key})
        with opener.open(req, timeout=1) as response:
            assert "decisions" in json.load(response)
        print("Verified local dashboard and API")
        break
    except (OSError, ValueError):
        continue
else:
    raise SystemExit("Check launchctl status and service.log")
