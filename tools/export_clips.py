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
from datetime import datetime
from pathlib import Path
from statistics import median

MISSING = -32768
HALVES = {"firstHalf": 1, "secondHalf": 2}
SHOTS = {"ShotWide", "SavedShot", "BlockedShot", "ShotWoodWork", "OtherShot"}
STRUCK = {"shot", "goal", "penalty"}
FPS = 25
SET_PIECES = {
    "CornerKick": "corner",
    "ThrowIn": "throw",
    "FreeKick": "freekick",
    "GoalKick": "goalkick",
    "KickOff": "kickoff",
    "Penalty": "penalty",
}
CREDIT = (
    "Match data: open German Bundesliga and 2. Bundesliga matches, used under CC BY 4.0, "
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
        # Shots also carry the moment the ball was struck, matched to the positions by the data's authors.
        exact = node.get("CalculatedTimestamp")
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
            "when": when, "exact": datetime.fromisoformat(exact) if exact and kind in STRUCK else None,
            "kind": kind, "side": teams[team]["side"],
            "player": player, "receiver": receiver, "success": success,
        })
    kickoffs = dict(kickoffs)
    for e in events:
        # A kick-off is the first event of its half, so the latest one that has started is the right half.
        e["half"] = max((h for h, start in kickoffs.items() if start <= e["when"]), default=1)
    return kickoffs, events


class Half:
    """Every position in one half, held as whole centimetres so a full match fits in memory."""

    def __init__(self):
        self.first = None
        self.start = None
        self.xy = {}
        self.possession = {}

    def add(self, key, frames):
        """The ball goes in first, because its first frame starts the count."""
        if key == "ball":
            self.first = frames[0][0]
        track = array("h")
        for n, x, y in frames:
            at = (n - self.first) * 2
            if at < 0:
                continue
            track.extend([MISSING] * (at - len(track)))
            track.extend((x, y))
        self.xy[key] = track

    def at(self, key, frame):
        track = self.xy.get(key)
        if track is None or frame < 0 or frame * 2 >= len(track) or track[frame * 2] == MISSING:
            return None
        return track[frame * 2], track[frame * 2 + 1]

    def frame(self, when):
        return round((when - self.start).total_seconds() * FPS)


def read_positions(source):
    """Stream the large positions file one player at a time."""
    halves = {1: Half(), 2: Half()}
    waiting = []
    rows, live, half, key, began = [], {}, None, None, None
    for step, node in ET.iterparse(source, events=("start", "end")):
        if node.tag == "FrameSet" and step == "start":
            half = HALVES.get(node.get("GameSection"))
            key = "ball" if (node.get("TeamId") or "").upper() == "BALL" else node.get("PersonId")
            rows, live, began = [], {}, None
        elif node.tag == "Frame" and step == "end":
            n = int(node.get("N"))
            rows.append((n, centimetres(node.get("X")), centimetres(node.get("Y"))))
            if key == "ball":
                began = began or datetime.fromisoformat(node.get("T"))
                if node.get("BallStatus") == "1":
                    live[n] = {"1": "h", "2": "a"}.get(node.get("BallPossession"), "-")
            node.clear()
        elif node.tag == "FrameSet" and step == "end":
            if half and rows:
                if key == "ball":
                    halves[half].add(key, rows)
                    halves[half].start = began
                    halves[half].possession = {n - rows[0][0]: v for n, v in live.items()}
                else:
                    waiting.append((half, key, array("i", [v for row in rows for v in row])))
            node.clear()
    # Players wait until the end because the ball can come last in the file.
    for half, key, flat in waiting:
        if halves[half].first is None:
            raise ValueError(f"No ball positions in half {half}")
        halves[half].add(key, list(zip(flat[::3], flat[1::3], flat[2::3])))
    return halves


def gaps(positions, passes, shift):
    """Distance in metres between ball and passer at each pass, if events ran `shift` frames late."""
    found = []
    for frame, player in passes:
        ball, feet = positions.at("ball", frame - shift), positions.at(player, frame - shift)
        if ball and feet:
            found.append(math.hypot(ball[0] - feet[0], ball[1] - feet[1]) / 100)
    return found


def event_delay(positions, events):
    """Frames by which the event clock runs late, found where passers are closest to the ball.

    Events were typed in by people watching, on a different clock from the cameras.
    """
    passes = [(positions.frame(e["when"]), e["player"]) for e in events if e["kind"] == "pass" and e["player"]]
    best = min(range(-5 * FPS, 5 * FPS + 1), key=lambda s: (median(gaps(positions, passes, s) or [math.inf]), abs(s)))
    return best, gaps(positions, passes, 0), gaps(positions, passes, best)


def find_goals(job, teams, settings, kickoffs, events):
    """One clip per goal, named after the scorer and the new score. Times are frames within the half."""
    players = {pid: p for t in teams.values() for pid, p in t["players"].items()}
    score = {"home": 0, "away": 0}
    clips = []
    for e in events:
        if e["kind"] != "goal":
            continue
        before = [score["home"], score["away"]]
        score[e["side"]] += 1
        minute = football_minute((e["frame"] - kickoffs[e["half"]]) / FPS, e["half"])
        player = players.get(e["player"])
        scorer = player["name"] if player else job["teams"][e["side"]]["short"]
        if player and player["side"] != e["side"]:
            scorer += " own goal"
        name = f"{job['slug']}-{minute.replace('+', '-')}"
        repeat = sum(c["minute"] == minute for c in clips)
        clips.append({
            "id": f"{name}-{repeat + 1}" if repeat else name,
            "title": f"{scorer}, {score['home']}:{score['away']}",
            "scorer": scorer, "result": f"{score['home']}:{score['away']}", "minute": minute, "half": e["half"], "teams": job["teams"], "score": before,
            "start": max(kickoffs[e["half"]], e["frame"] - settings["before"] * FPS),
            "end": e["frame"] + settings["after"] * FPS,
        })
    return clips


def football_minute(seconds, half):
    """The 89th minute starts at 88:00. Stoppage time is written 90+2."""
    minute = int(seconds // 60) + 1
    return f"{half * 45}+{minute - 45}" if minute > 45 else str(minute + (half - 1) * 45)


def centimetres(value):
    number = float(value)
    return round(number * 100) if math.isfinite(number) else MISSING


def build_clip(spec, match, positions, kickoff, events):
    teams = match["teams"]
    frames = range(spec["start"], spec["end"] + 1)
    players = sorted(
        (p for t in teams.values() for pid, p in t["players"].items() if any(positions.at(pid, f) for f in frames)),
        key=lambda p: (p["side"] != "home", p["number"]),
    )
    xy = array("h")
    for f in frames:
        for key in ["ball", *(p["id"] for p in players)]:
            xy.extend(positions.at(key, f) or (MISSING, MISSING))
    if sys.byteorder == "big":
        xy.byteswap()
    on_pitch = {p["id"] for p in players}
    inside = [{
        "t": (e["frame"] - spec["start"]) / FPS, "kind": e["kind"], "side": e["side"],
        "player": e["player"] if e["player"] in on_pitch else None,
        "receiver": e["receiver"] if e["receiver"] in on_pitch else None,
        "success": e["success"],
    } for e in events if e["half"] == spec["half"] and e["frame"] in frames]
    sides = {t["side"]: {"name": t["name"], **spec["teams"][t["side"]]} for t in teams.values()}
    return {
        "version": 1, "id": spec["id"], "title": spec["title"],
        "match": {"competition": match["competition"], "date": match["date"], "home": sides["home"], "away": sides["away"]},
        "score": spec["score"], "half": spec["half"],
        "clock": (spec["start"] - kickoff) / FPS + (spec["half"] - 1) * 2700,
        "fps": FPS, "frameCount": len(frames),
        "pitch": {"length": match["length"], "width": match["width"]},
        "players": players, "events": inside,
        "positions": base64.b64encode(xy.tobytes()).decode(),
        "possession": "".join(positions.possession.get(f, "-") for f in frames),
    }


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
        with open_data(args.data, match_id, "positions") as f:
            halves = read_positions(f)
        start_frames = {}
        for half, positions in halves.items():
            if positions.first is None:
                continue
            # Each half has its own first frame, so a delay is measured for each.
            in_half = [e for e in events if e["half"] == half]
            delay, before, after = event_delay(positions, in_half)
            for e in in_half:
                e["frame"] = positions.frame(e["exact"]) if e["exact"] else positions.frame(e["when"]) - delay
            start_frames[half] = positions.frame(kickoffs[half]) - delay
            if after:
                print(f"{job['slug']} half {half}: events {delay / FPS:+.2f} s, {len(after)} passes, "
                      f"ball to passer {median(before):.1f} m before and {median(after):.1f} m after")
        events.sort(key=lambda e: (e["half"], e["frame"]))
        for spec in find_goals(job, match["teams"], settings, start_frames, events):
            clip = build_clip(spec, match, halves[spec["half"]], start_frames[spec["half"]], events)
            text = json.dumps(clip, ensure_ascii=False, separators=(",", ":"))
            (args.out / f"{spec['id']}.json").write_text(text, encoding="utf-8")
            summaries.append({
                "id": spec["id"], "scorer": spec["scorer"], "score": spec["result"], "minute": spec["minute"],
                "fixture": f"{clip['match']['home']['short']} v {clip['match']['away']['short']}",
            })
            print(f"{spec['id']}: {clip['frameCount']} frames, {len(clip['players'])} players, "
                  f"{len(clip['events'])} events, {len(text) // 1024} KB")
    summaries.sort(key=lambda c: c["id"] != settings["first"])
    index = {"credit": CREDIT, "creditUrl": CREDIT_URL, "clips": summaries}
    (args.out / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
