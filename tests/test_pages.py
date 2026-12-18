"""Tests for the pages' own logic (gui/static/*.js), run under Node. Skipped without `node`.

    python3 -m unittest discover -s tests -v

The modules are copied beside a package.json that marks them as ES modules, so this does not
depend on Node guessing the module type of a bare .js file.
"""
import json
import os
import shutil
import subprocess
import tempfile
import textwrap
import unittest

STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "gui", "static")
NODE = shutil.which("node")


@unittest.skipUnless(NODE, "node is not installed")
class PagesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="vc-pages-")
        shutil.copytree(STATIC, os.path.join(cls.tmp, "static"))
        with open(os.path.join(cls.tmp, "package.json"), "w") as f:
            json.dump({"type": "module"}, f)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def js(self, body):
        """Run a module body; it prints one JSON value, which is returned."""
        path = os.path.join(self.tmp, "t.mjs")
        with open(path, "w") as f:
            f.write(textwrap.dedent(body))
        p = subprocess.run([NODE, path], capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        return json.loads(p.stdout)

    def test_threshold_at_half_is_the_more_confidence_rule(self):
        # an A record with neither name listed is no call: right for neither, at 50% too
        out = self.js("""
            import { score, scoreAt, callAt } from "./static/stats.js";
            const rows = [{label: "A", p_a: 0, p_b: 0}, {label: "B", p_a: 0.1, p_b: 0.4},
                          {label: "A", p_a: 0.2, p_b: 0.2}, {label: "B", p_a: 0.3, p_b: 0.3},
                          {label: "A", p_a: 0.5, p_b: 0.1}, {label: "B", p_a: 0.6, p_b: 0.2}];
            const pick = (s) => ({aRight: s.aRight, aN: s.aN, bRight: s.bRight, bN: s.bN, balanced: s.balanced, calls: s.calls});
            const two = rows.slice(0, 2);
            console.log(JSON.stringify({
              plain: pick(score(rows, {ci: false})), half: pick(scoreAt(rows, 0.5)),
              two: scoreAt(two, 0.5).balanced, twoPlain: score(two, {ci: false}).balanced,
              tie: [callAt(rows[0], 0.5), callAt(rows[2], 0.5), callAt(rows[2], 0.4), callAt(rows[2], 0.6)],
            }));
        """)
        self.assertEqual(out["half"], out["plain"])
        self.assertEqual(out["plain"]["aRight"], 1)       # the two tied A records are not right
        self.assertEqual(out["two"], 0.5)                 # not 100%: the tied A record is no call
        self.assertEqual(out["two"], out["twoPlain"])
        self.assertEqual(out["tie"], [None, None, "B", "A"])   # off 50% a tie's lean of 0.5 falls on a side

    def test_gallery_links_cut_at_the_exact_threshold(self):
        # two leans closer than any fixed epsilon: each call count's link shows its own records
        out = self.js("""
            import { scoreAt, bestThreshold, lean } from "./static/stats.js";
            import * as F from "./static/filters.js";
            const row = (key, label, l) => ({key, label, reference: true, p_a: 1 - l, p_b: l});
            const rows = [row("a", "A", 0.4002), row("b", "B", 0.400200001), row("a2", "A", 0.1), row("b2", "B", 0.9)];
            const t = bestThreshold(rows).t, at = scoreAt(rows, t);
            const keys = (f) => F.apply(rows, F.parse(f)).map((r) => r.key).sort();
            console.log(JSON.stringify({
              between: lean(rows[0]) < t && t < lean(rows[1]), calls: at.calls,
              B: keys({gt: String(t), tie: "0"}), A: keys({le: String(t), tie: "0"}),
              text: F.describe(F.parse({gt: "0.40020000049999997", le: "0.5"}), ["Aa aa", "Bb bb"]).map((d) => d.text),
            }));
        """)
        self.assertTrue(out["between"])
        self.assertEqual(out["calls"], {"A": {"n": 2, "right": 2}, "B": {"n": 2, "right": 2}})
        self.assertEqual(out["B"], ["b", "b2"])
        self.assertEqual(out["A"], ["a", "a2"])
        self.assertEqual(out["text"], ["bb's share above 40.02%", "bb's share 50% or less"])

    def test_season_drill_down_stays_inside_the_scored_records(self):
        # a month filter (June) and observers-with-both: the season rows' links add `month` as a
        # drill-down, so they show the records the row scored, not the whole season recounted
        out = self.js("""
            import * as F from "./static/filters.js";
            const row = (key, label, month, user) => ({key, label, month, user, reference: true, p_a: 0.3, p_b: 0.2});
            const all = [row("j1", "A", 6, "u1"), row("j2", "B", 6, "u1"), row("j3", "A", 6, "u2"),
                         row("l1", "B", 7, "u2"), row("l2", "A", 7, "u3"), row("x", "B", null, "u1")];
            const keys = (rs) => rs.map((r) => r.key).sort();
            const page = F.parse({months: "6", both: "1"}), bm = new Set([6, 7, 8]);
            const scored = F.apply(all, page, {drill: false});
            const other = [1, 2, 3, 4, 5, 9, 10, 11, 12];
            console.log(JSON.stringify({
              scored: keys(scored),
              row: keys(scored.filter((r) => bm.has(r.month))), link: keys(F.apply(all, {...page, month: "6,7,8"})),
              old: keys(F.apply(all, {...page, months: "6,7,8"})),
              rest: keys(scored.filter((r) => r.month && !bm.has(r.month))), restLink: keys(F.apply(all, {...page, month: other.join(",")})),
              one: keys(F.apply(all, F.parse({month: "7"}))),
              text: F.describe(F.parse({month: "6,7,8"}), ["Aa aa", "Bb bb"]).map((d) => d.text),
            }));
        """)
        self.assertEqual(out["scored"], ["j1", "j2"])
        self.assertEqual(out["link"], out["row"])
        self.assertEqual(out["restLink"], out["rest"])
        self.assertNotEqual(out["old"], out["row"])        # replacing the page filter showed other records
        self.assertEqual(out["one"], ["l1", "l2"])         # one month still works (the month chart's bars)
        self.assertEqual(out["text"], ["found in Jun Jul Aug"])

    def test_a_save_already_on_the_server_is_not_rebased_twice(self):
        out = self.js("""
            import { settleConflict, rebaseNotes } from "./static/tabs/notes.js";
            const base = "# Notes\\n", draft = "# Notes\\nhello\\n";
            console.log(JSON.stringify({
              old: rebaseNotes(base, draft, draft),
              twin: settleConflict(base, draft, draft, draft),
              typedSince: settleConflict(base, draft, draft, draft + "more\\n"),
              same: settleConflict(base, "# Notes\\nx\\n", draft, "# Notes\\nx\\n"),
              pin: settleConflict(base, "# Notes\\n- inat_2\\n", draft, draft),
              apart: settleConflict("a\\nb\\n", "z\\n", "a\\nb\\nc\\n", "a\\nb\\nc\\n"),
            }));
        """)
        self.assertEqual(out["old"], "# Notes\nhello\nhello\n")   # what rebasing alone did
        self.assertEqual(out["twin"], {"text": "# Notes\nhello\n", "lack": 0})
        self.assertEqual(out["typedSince"], {"text": "# Notes\nhello\nmore\n", "lack": 0})
        self.assertEqual(out["same"], {"text": "# Notes\nx\n", "lack": 0})
        self.assertEqual(sorted(out["pin"]["text"].split("\n")), sorted("# Notes\nhello\n- inat_2\n".split("\n")))   # a real insertion is still taken in
        self.assertEqual(out["apart"], {"text": "a\nb\nc\n\nz\n", "lack": 1})

    def test_closing_save_stays_small_and_always_asks_for_the_merge(self):
        out = self.js("""
            import { closingSave, KEEPALIVE_MAX } from "./static/tabs/notes.js";
            const bytes = (o) => new TextEncoder().encode(JSON.stringify(o)).length;
            const lines = (n, w) => Array.from({length: n}, (_, i) => `${w} line ${i} ` + "x".repeat(60)).join("\\n") + "\\n";
            const base = lines(330, "kept"), sending = base + "typed, half\\n", text = base + "typed, half way\\n";   // about 24 KB each
            const big = closingSave(text, [base, sending]);
            // a 35,000-byte line replaced by 27,000 bytes: the long line can't be sent as gone
            const long = closingSave("# N\\n" + "n".repeat(27000) + "\\n", ["# N\\n" + "o".repeat(35000) + "\\nshort, deleted\\n"]);
            const huge = closingSave(lines(1000, "é"), [base]);   // over the limit whatever is left out
            console.log(JSON.stringify({
              small: closingSave("a\\nnew\\n", ["a\\nold\\n\\n", "a\\nne\\n", null]),
              bigBytes: bytes(big), textBytes: bytes({text}), bigGone: big.gone, naive: bytes({text, base, also: sending}),
              max: KEEPALIVE_MAX, long: {merge: long.merge, gone: long.gone, bytes: bytes(long)},
              huge: {merge: huge.merge, gone: huge.gone.length},
            }));
        """)
        self.assertEqual(out["small"], {"text": "a\nnew\n", "merge": True, "gone": ["old", "ne"]})
        self.assertEqual(out["bigGone"], ["typed, half"])
        self.assertLess(out["bigBytes"], out["textBytes"] + 200)      # the text plus a little, not three texts
        self.assertGreater(out["naive"], 65536)                        # what sending base and the save out would cost
        self.assertLess(out["bigBytes"], out["max"])
        # too big with every dropped line: the longest are left out, the merge never is
        self.assertEqual(out["long"]["merge"], True)
        self.assertEqual(out["long"]["gone"], ["short, deleted"])
        self.assertLess(out["long"]["bytes"], out["max"])
        self.assertEqual(out["huge"], {"merge": True, "gone": 0})

    def test_closing_save_over_the_limit_still_keeps_a_pin(self):
        # the body the page sends when `gone` doesn't fit, given to the server's merge
        import test_server as ts
        old = "o" * 35000
        out = self.js("""
            import { closingSave } from "./static/tabs/notes.js";
            console.log(JSON.stringify(closingSave("# N\\n" + "n".repeat(27000) + "\\n", ["# N\\n" + "o".repeat(35000) + "\\nshort, deleted\\n"])));
        """)
        cur = "# N\n" + old + "\nshort, deleted\n\n## Pinned records\n- inat_2\n"   # a pin landed meanwhile
        merged = ts.server.merge_notes(out["text"], cur, out["gone"])
        self.assertTrue(merged.startswith(out["text"].rstrip()))
        self.assertIn("- inat_2", merged)                 # the pin is kept
        self.assertNotIn("short, deleted", merged)
        self.assertIn(old, merged)                        # the price: the long deleted line comes back, at the end

    def test_second_closing_save_does_not_bring_back_the_first(self):
        # close (stay), type on, close again before any save was answered
        import test_server as ts
        out = self.js("""
            import { closingSave, closingTexts } from "./static/tabs/notes.js";
            const closed = closingTexts(), saved = "# N\\n";
            const first = closingSave("# N\\nhello\\n", [saved, null, ...closed.texts()]);
            closed.add("# N\\nhello\\n");
            const second = closingSave("# N\\nhello world\\n", [saved, null, ...closed.texts()]);
            console.log(JSON.stringify({first, second}));
        """)
        notes = ts.server.merge_notes(out["first"]["text"], "# N\n", out["first"]["gone"])
        self.assertEqual(notes, "# N\nhello\n")
        self.assertEqual(out["second"]["gone"], ["hello"])
        self.assertEqual(ts.server.merge_notes(out["second"]["text"], notes, out["second"]["gone"]), "# N\nhello world\n")

    def test_staying_after_a_closing_save_does_not_double_the_page_s_lines(self):
        out = self.js("""
            import { settleConflict, closingTexts } from "./static/tabs/notes.js";
            // the user closed, the server merged a pin in, and the user stayed: the next save's 409
            const b0 = "# N\\n", mine = "# N\\nmine\\n", cur = "# N\\nmine\\n\\n## Pinned records\\n- inat_2\\n";
            // a save was out when the page closed: its answer must not forget the closing save
            const closed = closingTexts();
            closed.add("an older closing save");
            const mark = closed.mark();          // the save goes out
            closed.add(mine);                    // the page closes, the user stays
            closed.retire(mark);                 // the save's answer is in
            const kept = closed.texts();
            const later = closed.mark(); closed.retire(later);   // a save sent after the closing one
            console.log(JSON.stringify({
              stayed: settleConflict(b0, cur, mine, mine, [mine]), without: settleConflict(b0, cur, mine, mine),
              typed: settleConflict(b0, cur, mine + "more\\n", mine + "more\\n", [mine]),
              kept, ordering: settleConflict(b0, cur, mine + "more\\n", mine + "more\\n", kept), after: closed.texts(),
              // nothing was merged in: notes.md is the closing save's text, the page typed on (no newline yet)
              same: settleConflict(b0, mine, mine + "mo", mine + "mo", [mine]),
              // two closing saves, the older one landed
              older: settleConflict(b0, "# N\\nmi\\n\\n- pin\\n", mine, mine, [mine, "# N\\nmi\\n"]),
            }));
        """)
        self.assertEqual(out["stayed"], {"text": "# N\nmine\n\n## Pinned records\n- inat_2\n", "lack": 0})
        self.assertEqual(out["without"]["text"].count("mine"), 2)      # rebased from the old base, the page's line doubles
        self.assertEqual(out["typed"], {"text": "# N\nmine\nmore\n\n## Pinned records\n- inat_2\n", "lack": 0})
        self.assertEqual(out["kept"], ["# N\nmine\n"])
        self.assertEqual(out["ordering"], out["typed"])
        self.assertEqual(out["after"], [])
        self.assertEqual(out["same"], {"text": "# N\nmine\nmo", "lack": 0})
        self.assertEqual(out["older"]["lack"], 0)
        self.assertEqual(out["older"]["text"].count("mi"), 1)
        self.assertIn("- pin", out["older"]["text"])

    def test_a_month_that_is_not_one_is_ignored_not_an_error(self):
        # a hand-edited link: month=1.5 once made the gallery's filter chips throw
        out = self.js("""
            import { parse, apply, describe } from "./static/filters.js";
            const rows = [1, 2, 6].map((m, i) => ({ key: "inat_" + i, label: "A", reference: true, p_a: 0.6, p_b: 0.2, month: m }));
            const q = (s) => parse(Object.fromEntries(new URLSearchParams(s)));
            const keys = (s) => apply(rows, q(s)).map((r) => r.month);
            const chip = (s) => describe(q(s), ["Pluteus cervinus", "Pluteus hongoi"]).map((c) => c.text);
            console.log(JSON.stringify({ frac: keys("month=1.5"), mixed: keys("month=1.5,2,x,13"), chip: chip("month=1.5"), chips: chip("month=1.5,2&months=6.5,6") }));
        """)
        self.assertEqual(out["frac"], [])
        self.assertEqual(out["mixed"], [2])
        self.assertEqual(out["chip"], ["found in no month"])
        self.assertEqual(out["chips"], ["Jun", "found in Feb"])

    def test_tags_saved_while_the_views_tab_loads_stay_on_its_snapshot(self):
        out = self.js("""
            import { overlay } from "./static/tabs/views.js";
            // the GET read views.json before a POST {inat_1: {1: "gills"}} landed; the POST was
            // acknowledged before the mount finished loading
            const snapshot = {inat_1: {0: "cap"}, inat_2: {0: "stem"}};
            const landed = [{inat_1: {1: "gills"}}], pending = {inat_2: {0: null}, inat_3: {2: "base"}};
            console.log(JSON.stringify(overlay(snapshot, [...landed, null, pending])));
        """)
        self.assertEqual(out, {"inat_1": {"0": "cap", "1": "gills"}, "inat_3": {"2": "base"}})


if __name__ == "__main__":
    unittest.main()
