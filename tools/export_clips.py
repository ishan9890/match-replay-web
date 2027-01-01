"""Cut a short web clip around every goal in the open Bundesliga match files (IDSSE dataset).

    python tools/export_clips.py DATA_FOLDER public/clips

DATA_FOLDER holds the original XML files, plain or gzipped. tools/clips.json
says which matches to read and how each team is drawn. Needs Python 3.11 or newer and no other packages.
"""

import argparse
import base64
import gzip
import json
import math
import sys
import xml.etree.ElementTree as ET
from array import array
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import median

MISSING = -32768
HALVES = {"firstHalf": 1, "secondHalf": 2}
SHOTS = {"ShotWide", "SavedShot", "BlockedShot", "ShotWoodWork", "OtherShot"}
SET_PIECES = {
    "CornerKick": "corner",
    "ThrowIn": "throw",
    "FreeKick": "freekick",
    "GoalKick": "goalkick",
    "KickOff": "kickoff",
    "Penalty": "penalty",
}
CREDIT = (
    "Match data: seven German Bundesliga and 2. Bundesliga matches released under CC BY 4.0, "
    "cut into short clips and rounded to the nearest centimetre. Source:"
)
CREDIT_URL = "https://doi.org/10.1038/s41597-025-04505-y"


def open_data(folder, match_id, kind):
    """Find a file by what it holds, so both .xml and .xml.gz work."""
    found = sorted(folder.glob(f"*{kind}*{match_id}.xml")) + sorted(folder.glob(f"*{kind}*{match_id}.xml.gz"))
    if not found:
        raise FileNotFoundError(f"No {kind} file for match {match_id} in {folder}")
    return gzip.open(found[0], "rb") if found[0].suffix == ".gz" else open(found[0], "rb")


def read_match(source):
    root = ET.parse(source).getroot()
    general = root.find(".//General").attrib
    pitch = root.find(".//Environment").attrib
    teams = {}
    for team in root.iter("Team"):
        side = "home" if team.get("Role") == "home" else "away"
        teams[team.get("TeamId")] = {
            "side": side,
            "name": team.get("TeamName"),
            "players": {
                p.get("PersonId"): {
                    "id": p.get("PersonId"),
                    "side": side,
                    "number": int(p.get("ShirtNumber")),
                    "name": p.get("LastName") or p.get("Shortname"),
                    "keeper": p.get("PlayingPosition") == "TW",
                }
                for p in team.iter("Player")
            },
        }
    return {
        "competition": general.get("CompetitionName", ""),
        "date": general["KickoffTime"][:10],
        "length": float(pitch["PitchX"]),
        "width": float(pitch["PitchY"]),
        "teams": teams,
    }


def read_events(source, teams):
    """Events with the absolute time they happened. Returns (kick-off per half, events)."""
    kickoffs, events = [], []
    for node in ET.parse(source).getroot().iter("Event"):
        chain, inner = [], node
        while len(inner):
            inner = inner[0]
            chain.append(inner)
        if not chain:
            continue
        names = [c.tag for c in chain]
        values = {}
        for c in reversed(chain):
            values.update(c.attrib)
        when = datetime.fromisoformat(node.get("EventTime"))
        if "KickOff" in names and "GameSection" in chain[names.index("KickOff")].attrib:
            kickoffs.append((HALVES.get(values["GameSection"]), when))
        kind = next((SET_PIECES[n] for n in names if n in SET_PIECES), None)
        success = None
        player, team, receiver = values.get("Player"), values.get("Team"), None
        last = names[-1]
        if last == "SuccessfulShot":
            kind, success = "goal", True
        elif last == "OwnGoal":
            # The goal counts for the other team.
            kind, success = "goal", True
            team = next((t for t in teams if t != team), None)
        elif last in SHOTS:
            kind, success = "penalty" if kind == "penalty" else "shot", False
        elif last in ("Pass", "Cross") or "Play" in names:
            kind = kind or "pass"
            success = values.get("Evaluation", "").startswith("successful")
            receiver = values.get("Recipient") if success else None
        elif last == "Foul":
            kind, team, player = "foul", values.get("TeamFouler"), values.get("Fouler")
        elif kind is None:
            continue
        if team not in teams:
            continue
        events.append({
            "when": when, "kind": kind, "side": teams[team]["side"],
            "player": player, "receiver": receiver, "success": success,
        })
    events.sort(key=lambda e: e["when"])
    return dict(kickoffs), events


def read_frames(source, windows):
    """Stream the large positions file, keeping only frames inside the wanted time windows."""
    kept = [{} for _ in windows]
    section = person = team = None
    for step, node in ET.iterparse(source, events=("start", "end")):
        if node.tag == "FrameSet":
            if step == "start":
                section = HALVES.get(node.get("GameSection"))
                team, person = node.get("TeamId"), node.get("PersonId")
            else:
                node.clear()
        elif node.tag == "Frame" and step == "end":
            stamp = node.get("T")
            for (half, start, end), store in zip(windows, kept):
                # Both are written in UTC in the same way, so text order is time order.
                if half == section and start <= stamp <= end:
                    key = "ball" if team.upper() == "BALL" else person
                    store.setdefault(key, {})[int(node.get("N"))] = dict(node.attrib)
            node.clear()
    return kept


def find_goals(job, teams, settings, kickoffs, events):
    """One clip per goal, named after the scorer and the new score."""
    players = {pid: p for t in teams.values() for pid, p in t["players"].items()}
    score = {"home": 0, "away": 0}
    clips = []
    for e in events:
        if e["kind"] != "goal":
            continue
        score[e["side"]] += 1
        half = max(h for h, start in kickoffs.items() if start <= e["when"])
        minute = football_minute((e["when"] - kickoffs[half]).total_seconds(), half)
        player = players.get(e["player"])
        scorer = player["name"] if player else job["teams"][e["side"]]["short"]
        if player and player["side"] != e["side"]:
            scorer += " own goal"
        name = f"{job['slug']}-{minute.replace('+', '-')}"
        repeat = sum(c["minute"] == f"{minute} min" for c in clips)
        clips.append({
            "id": f"{name}-{repeat + 1}" if repeat else name,
            "title": f"{scorer}, {score['home']}:{score['away']}",
            "minute": f"{minute} min", "half": half, "teams": job["teams"],
            "start": max(kickoffs[half], e["when"] - timedelta(seconds=settings["before"])),
            "end": e["when"] + timedelta(seconds=settings["after"]),
        })
    return clips


def football_minute(seconds, half):
    """The 89th minute starts at 88:00. Stoppage time is written 90+2."""
    minute = int(seconds // 60) + 1
    return f"{half * 45}+{minute - 45}" if minute > 45 else str(minute + (half - 1) * 45)


def ball_distance(clip_xy, players, event, fps=25):
    """How far the ball is from the player at an event, in metres. Small means the two sources agree."""
    ids = [p["id"] for p in players]
    if event["player"] not in ids:
        return None
    row = round(event["t"] * fps) * (len(ids) + 1) * 2
    col = row + (ids.index(event["player"]) + 1) * 2
    values = clip_xy[row], clip_xy[row + 1], clip_xy[col], clip_xy[col + 1]
    return None if MISSING in values else math.hypot(values[0] - values[2], values[1] - values[3]) / 100


def centimetres(value):
    number = float(value)
    return round(number * 100) if math.isfinite(number) else MISSING


def build_clip(spec, match, teams, kickoff, events, frames):
    ball = frames.get("ball")
    if not ball:
        raise ValueError(f"{spec['id']}: no ball positions in this window")
    numbers = sorted(ball)
    first = datetime.fromisoformat(ball[numbers[0]]["T"])
    numbers = list(range(numbers[0], numbers[-1] + 1))
    everyone = {pid: p for team in teams.values() for pid, p in team["players"].items()}
    players = sorted(
        (everyone[pid] for pid in frames if pid in everyone),
        key=lambda p: (p["side"] != "home", p["number"]),
    )
    xy = array("h")
    possession = []
    for n in numbers:
        for key in ["ball", *(p["id"] for p in players)]:
            frame = frames[key].get(n)
            xy.extend([centimetres(frame["X"]), centimetres(frame["Y"])] if frame else [MISSING, MISSING])
        state = ball.get(n, {})
        live = state.get("BallStatus") == "1"
        possession.append({"1": "h", "2": "a"}.get(state.get("BallPossession"), "-") if live else "-")
    duration = (len(numbers) - 1) / 25
    score = [0, 0]
    inside = []
    on_pitch = {p["id"] for p in players}
    for e in events:
        t = (e["when"] - first).total_seconds()
        if t < 0 and e["kind"] == "goal":
            score[e["side"] == "away"] += 1
        if 0 <= t <= duration:
            inside.append({
                "t": round(t, 2), "kind": e["kind"], "side": e["side"],
                "player": e["player"] if e["player"] in on_pitch else None,
                "receiver": e["receiver"] if e["receiver"] in on_pitch else None,
                "success": e["success"],
            })
    half = spec["half"]
    by_side = {t["side"]: {"name": t["name"], **spec["teams"][t["side"]]} for t in teams.values()}
    distances = [d for e in inside if e["kind"] == "pass" and (d := ball_distance(xy, players, e)) is not None]
    if sys.byteorder == "big":
        xy.byteswap()
    return {
        "version": 1, "id": spec["id"], "title": spec["title"],
        "match": {"competition": match["competition"], "date": match["date"], **by_side},
        "score": score, "half": half,
        "clock": round((first - kickoff).total_seconds() + (half - 1) * 2700, 2),
        "fps": 25, "frameCount": len(numbers),
        "pitch": {"length": match["length"], "width": match["width"]},
        "players": players, "events": inside,
        "positions": base64.b64encode(xy.tobytes()).decode(),
        "possession": "".join(possession),
    }, distances


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("data", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--moments", type=Path, default=Path(__file__).with_name("clips.json"))
    args = parser.parse_args(argv)
    args.out.mkdir(parents=True, exist_ok=True)
    settings = json.loads(args.moments.read_text(encoding="utf-8"))
    summaries = []
    for match_id, job in settings["matches"].items():
        with open_data(args.data, match_id, "matchinformation") as f:
            match = read_match(f)
        with open_data(args.data, match_id, "events") as f:
            kickoffs, events = read_events(f, match["teams"])
        specs = find_goals(job, match["teams"], settings, kickoffs, events)
        windows = [(s["half"], *(s[k].astimezone(timezone.utc).isoformat("T", "milliseconds") for k in ("start", "end"))) for s in specs]
        with open_data(args.data, match_id, "positions") as f:
            found = read_frames(f, windows)
        for spec, frames in zip(specs, found):
            clip, distances = build_clip(spec, match, match["teams"], kickoffs[spec["half"]], events, frames)
            text = json.dumps(clip, ensure_ascii=False, separators=(",", ":"))
            (args.out / f"{spec['id']}.json").write_text(text, encoding="utf-8")
            summaries.append({
                "id": spec["id"], "title": spec["title"], "minute": spec["minute"],
                "fixture": f"{clip['match']['home']['short']} v {clip['match']['away']['short']}",
            })
            gap = f"{median(distances):.1f} m" if distances else "unknown"
            print(f"{spec['id']}: {clip['frameCount']} frames, {len(clip['players'])} players, "
                  f"{len(clip['events'])} events, {len(text) // 1024} KB, ball to passer {gap}")
    summaries.sort(key=lambda c: c["id"] != settings["first"])
    index = {"credit": CREDIT, "creditUrl": CREDIT_URL, "clips": summaries}
    (args.out / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
