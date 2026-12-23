"""Configure the local collector key for the installed public plugin."""
import json
import subprocess
from pathlib import Path

command = ["bb", "plugin", "config", "second-opinion"]
config = json.loads(subprocess.check_output([*command, "--json"]))
default = config.get("schema", {}).get("analyticsOrigin", {}).get("default")
if config.get("values", {}).get("analyticsOrigin", default) != "http://127.0.0.1:47821":
    raise SystemExit("Check the local analytics origin in bb")
key = (Path.home() / "Library/Application Support/SecondOpinion/data/ingest.key").read_text()
result = subprocess.run([*command, "set", "analyticsKey", key], capture_output=True)
if result.returncode:
    raise SystemExit("Could not save the write key in bb")
print("Saved the local write credential. No thread consent changed.")
