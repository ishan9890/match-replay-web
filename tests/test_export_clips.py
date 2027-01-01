"""Run with: python -m unittest discover tests"""

import base64
import gzip
import json
import sys
import tempfile
import unittest
from array import array
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "tools"))
import export_clips  # noqa: E402

META = """<PutDataRequest><MatchInformation>
<General KickoffTime="2023-01-01T15:30:00.000+01:00" CompetitionName="Test league"/>
<Teams>
<Team TeamId="T1" Role="home" TeamName="Home FC"><Players>
<Player PersonId="P1" ShirtNumber="9" LastName="Nine" PlayingPosition="STZ"/>
<Player PersonId="P3" ShirtNumber="12" LastName="Bench" PlayingPosition=""/></Players></Team>
<Team TeamId="T2" Role="guest" TeamName="Away FC"><Players>
<Player PersonId="P2" ShirtNumber="1" LastName="Keeper" PlayingPosition="TW"/></Players></Team>
</Teams><Environment PitchX="105.00" PitchY="68.00"/></MatchInformation></PutDataRequest>"""


def event(time, body):
    return f'<Event EventId="{time}" EventTime="2023-01-01T{time}+01:00">{body}</Event>'


EVENTS = "<PutDataRequest>" + "".join([
    event("15:30:00.000", '<KickOff GameSection="firstHalf" TeamLeft="T1"><Play Team="T1" Player="P1" Evaluation="successfullyCompleted"><Pass/></Play></KickOff>'),
    event("15:30:03.000", '<OwnGoal Team="T2" Player="P2"/>'),
    event("15:30:11.000", '<Play Team="T1" Player="P1" Evaluation="successfullyCompleted" Recipient="P3"><Pass/></Play>'),
    event("15:30:12.500", '<ShotAtGoal Team="T1" Player="P1"><SuccessfulShot/></ShotAtGoal>')
    .replace("EventTime", 'CalculatedTimestamp="2023-01-01T15:30:12.000+01:00" EventTime'),
    event("15:30:13.000", '<Foul TeamFouler="T2" Fouler="P2" Fouled="P1"/>'),
    event("15:30:30.000", '<ShotAtGoal Team="T2" Player="P2"><ShotWide/></ShotAtGoal>'),
    event("15:30:12.500", '<Substitution Team="T1" PlayerIn="P3" PlayerOut="P1"/>'),
]) + "</PutDataRequest>"


# The real files mix time zones: events are in German time, positions in UTC.
def frameset(team, person, x, skip=(), extra=""):
    rows = "".join(
        f'<Frame N="{10000 + n}" T="2023-01-01T14:30:{n // 25:02d}.{n % 25 * 40:03d}+00:00" X="{x + n / 100:.2f}" Y="-1.50" {extra}/>'
        for n in range(25 * 20) if n not in skip)
    return f'<FrameSet GameSection="firstHalf" TeamId="{team}" PersonId="{person}">{rows}</FrameSet>'


POSITIONS = "<PutDataRequest><Positions>" + "".join([
    frameset("T1", "P1", -10), frameset("T2", "P2", 5, skip=[260]),
    frameset("BALL", "B", 0, extra='BallPossession="2" BallStatus="1"'),
]) + "</Positions></PutDataRequest>"

MOMENTS = {"first": "x-1-2", "before": 2, "after": 2, "matches": {"M1": {
    "slug": "x",
    "teams": {"home": {"short": "HOM", "colour": "#fff", "ink": "#000"}, "away": {"short": "AWY", "colour": "#000", "ink": "#fff"}}}}}


class ExportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as folder:
            data = Path(folder)
            (data / "a_matchinformation_M1.xml").write_text(META)
            (data / "a_events_raw_M1.xml").write_text(EVENTS)
            (data / "a_positions_raw_M1.xml.gz").write_bytes(gzip.compress(POSITIONS.encode()))
            (data / "moments.json").write_text(json.dumps(MOMENTS))
            export_clips.main([folder, str(data / "out"), "--moments", str(data / "moments.json")])
            cls.clip = json.loads((data / "out/x-1-2.json").read_text())
            cls.index = json.loads((data / "out/index.json").read_text())
        cls.xy = array("h")
        cls.xy.frombytes(base64.b64decode(cls.clip["positions"]))

    def test_window_and_clock(self):
        self.assertEqual(self.clip["frameCount"], 101)
        self.assertEqual(self.clip["clock"], 10)

    def test_events_are_moved_onto_the_clock_of_the_cameras(self):
        """The ball passes a player once. An event typed in two seconds late must land on that moment."""
        half = export_clips.Half()
        start = datetime.fromisoformat("2023-01-01T14:30:00+00:00")
        half.add("ball", [(100 + n, abs(n - 200) * 20, 0) for n in range(600)])
        half.add("P", [(100 + n, 0, 0) for n in range(600)])
        half.start = start
        late = [{"kind": "pass", "player": "P", "when": start + timedelta(seconds=10)}]
        delay, before, after = export_clips.event_delay(half, late)
        self.assertEqual((delay, before, after), (50, [10], [0]))

    def test_a_goal_uses_the_exact_moment_of_the_shot(self):
        # Typed in at 12.5 s, struck at 12.0 s.
        self.assertEqual(self.clip["events"][1]["t"], 2)

    def test_positions_are_centimetres_with_gaps_kept(self):
        # Frame 250 is the first: ball, home player, away player.
        self.assertEqual(self.xy[:6].tolist(), [250, -150, -750, -150, 750, -150])
        gap = (260 - 250) * 6 + 4
        self.assertEqual(self.xy[gap:gap + 2].tolist(), [export_clips.MISSING] * 2)

    def test_only_players_on_the_pitch(self):
        self.assertEqual([p["name"] for p in self.clip["players"]], ["Nine", "Keeper"])
        self.assertTrue(self.clip["players"][1]["keeper"])

    def test_events(self):
        self.assertEqual([(e["t"], e["kind"], e["side"]) for e in self.clip["events"]],
                         [(1, "pass", "home"), (2, "goal", "home"), (3, "foul", "away")])
        self.assertIsNone(self.clip["events"][0]["receiver"], "the receiver never appears in this clip")

    def test_own_goal_counts_for_the_other_team(self):
        self.assertEqual(self.clip["score"], [1, 0])

    def test_possession_and_index(self):
        self.assertEqual(set(self.clip["possession"]), {"a"})
        self.assertEqual(self.index["clips"][0]["fixture"], "HOM v AWY")

    def test_every_goal_gets_its_own_clip(self):
        self.assertEqual([(c["id"], c["scorer"], c["score"]) for c in self.index["clips"]],
                         [("x-1-2", "Nine", "2:0"), ("x-1", "Keeper own goal", "1:0")])

    def test_football_minutes(self):
        minute = export_clips.football_minute
        self.assertEqual([minute(0, 1), minute(2699, 1), minute(2700, 1), minute(2590, 2), minute(2765, 2)],
                         ["1", "45", "45+1", "89", "90+2"])


if __name__ == "__main__":
    unittest.main()
