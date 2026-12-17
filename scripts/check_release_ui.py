"""Validate installed UI evidence before tagging the exact main commit."""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import zipfile

PLATFORMS = {"linux-x64": "linux", "macos-arm64": "darwin", "windows-x64": "win32"}
STEPS = ["01-home", "02-setup", "03-models", "04-progress", "05-market", "06-filter", "07-profile"]


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def verify(folder, target, sha):
    data = json.loads((folder / "diagnostics.json").read_text(encoding="utf-8"))
    require(data["commit"] == sha and data["platform"] == PLATFORMS[target], "Wrong commit or platform")
    require(not data["errors"] and data["browser"], "Browser errors or missing browser version")
    require([e["checkpoint"] for e in data["events"] if "checkpoint" in e] == STEPS, "Missing checkpoints")
    images = set()
    for name in STEPS:
        png = (folder / (name + ".png")).read_bytes()
        require(png.startswith(b"\x89PNG\r\n\x1a\n") and struct.unpack(">II", png[16:24]) == (1440, 960)
                and png.endswith(b"IEND\xaeB`\x82"), "Incomplete screenshot " + name)
        images.add(hashlib.sha256(png).digest())
    require(len(images) == len(STEPS), "Repeated screenshots")
    videos = list(folder.glob("*.webm"))
    require(len(videos) == 1 and videos[0].stat().st_size > 1024, "Missing video")
    with videos[0].open("rb") as video:
        require(video.read(4) == b"\x1aE\xdf\xa3", "Invalid WebM")
    with zipfile.ZipFile(folder / "trace.zip") as trace:
        require(trace.testzip() is None and any(n.endswith(".trace") for n in trace.namelist()), "Broken trace")
    print(target, sha, "Chromium", data["browser"], "7 screenshots, video, trace OK",
          "HTTP errors:", [e["status"] for e in data["events"] if "status" in e])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--target", choices=PLATFORMS)
    parser.add_argument("--run", type=int)
    args = parser.parse_args()
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    if args.target:
        verify(args.folder, args.target, sha)
        return
    require(args.run, "Pass --run RUN_ID and a new destination")
    run = str(args.run)
    meta = json.loads(subprocess.check_output(["gh", "run", "view", run, "--json",
        "headSha,headBranch,event,workflowName,conclusion,jobs"]))
    require(meta["headSha"] == sha and meta["headBranch"] == "main" and meta["event"] == "push"
            and meta["workflowName"] == "Chives source install" and meta["conclusion"] == "success",
            "Expected a successful main push for this commit")
    jobs = meta["jobs"]
    require(sum(j["name"].startswith("market-rules (") for j in jobs) >= 2
            and all(j["conclusion"] == "success" for j in jobs)
            and all(any(j["name"].endswith(", " + t + ")") for j in jobs) for t in PLATFORMS),
            "Incomplete release matrix")
    args.folder.mkdir(parents=True, exist_ok=False)
    subprocess.run(["gh", "run", "download", run, "-D", str(args.folder)], check=True)
    for target in PLATFORMS:
        verify(args.folder / ("chives-ui-" + target), target, sha)


if __name__ == "__main__":
    main()
