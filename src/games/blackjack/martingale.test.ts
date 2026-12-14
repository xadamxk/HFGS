import { HistoryEntry, toEntry } from "../../core/history";
import { defaultSettings } from "../../settings";
import { latestRun, martingaleSets, summarizeSets } from "./martingale";
import { MartingaleView } from "./martingaleView";

let clock = 1000;
/** A bot hand in set `set` at `step` (bet doubling from 2), newest-first lists built below. */
function hand(
  set: string,
  step: number,
  net: number,
  cap = 100,
  run = "run1",
  base = 2
): HistoryEntry {
  const bet = Math.min(base * 2 ** (step - 1), cap);
  return toEntry(
    {
      outcome: net > 0 ? "WIN" : net < 0 ? "LOSE" : "TIE",
      wagered: bet,
      returned: bet + net,
      details: { martingale: { run, set, step, bet, cap } },
    },
    clock++
  );
}
/** The hand that ended set `set` at the cap (see martingale.ts). */
function resetHand(set: string, step: number, net: number): HistoryEntry {
  const entry = hand(set, step, net);
  (entry.details!.martingale as { reset?: boolean }).reset = true;
  return entry;
}
const manual = () =>
  toEntry({ outcome: "WIN", wagered: 2, returned: 4 }, clock++);
const newestFirst = (...entries: HistoryEntry[]) => entries.reverse();

describe("martingaleSets", () => {
  it("groups hands into sets and labels how each ended", () => {
    const entries = newestFirst(
      // recovered: lose 2, lose 4, win 8
      hand("a", 1, -2),
      hand("a", 2, -4),
      hand("a", 3, 8),
      manual(),
      // capped at 4: lose 2, lose 4, lose 4, win 4 → short
      hand("b", 1, -2, 4),
      hand("b", 2, -4, 4),
      hand("b", 3, -4, 4),
      hand("b", 4, 4, 4),
      // lose 2, lose 4, then winning it back would need more than the cap → reset
      hand("d", 1, -2),
      resetHand("d", 2, -4),
      // stopped after two losses → abandoned
      hand("c", 1, -2),
      hand("c", 2, -4)
    );
    const sets = martingaleSets(entries);
    expect(sets.map((s) => [s.id, s.result, s.hands, s.net])).toEqual([
      ["c", "abandoned", 2, -6],
      ["d", "reset", 2, -6],
      ["b", "short", 4, -6],
      ["a", "recovered", 3, 2],
    ]);
    expect(sets[2]).toMatchObject({ hitCap: true, peakBet: 4, steps: 4 });
    expect(sets[3]).toMatchObject({ hitCap: false, peakBet: 8, wagered: 14 });

    expect(summarizeSets(sets)).toEqual({
      sets: 4,
      finished: 4,
      recovered: 1,
      short: 1,
      reset: 1,
      abandoned: 1,
      averageHands: 2.75,
      longest: 4,
      worstNet: -6,
      net: -16,
    });
  });

  it("calls an unfinished set in progress only while its session is running", () => {
    const start = clock;
    const entries = newestFirst(hand("d", 1, -2), hand("d", 2, 0));
    expect(martingaleSets(entries, start)[0].result).toBe("open");
    expect(martingaleSets(entries, clock + 10)[0].result).toBe("abandoned");
    expect(martingaleSets(entries, null)[0].result).toBe("abandoned");
    expect(summarizeSets(martingaleSets(entries, start)).finished).toBe(0);
  });
});

describe("latestRun", () => {
  it("keeps only the newest run's sets", () => {
    const entries = newestFirst(
      hand("old", 1, -2, 100, "r1"),
      hand("old", 2, 4, 100, "r1"),
      hand("x", 1, 2, 100, "r2"),
      manual(),
      hand("y", 1, -2, 100, "r2")
    );
    const run = latestRun(entries)!;
    expect(run.id).toBe("r2");
    expect(run.hands).toBe(2);
    expect(run.sets.map((s) => [s.id, s.result])).toEqual([
      ["y", "abandoned"],
      ["x", "recovered"],
    ]);
    expect(run.startedAt).toBe(entries[2].at);
  });

  it("has nothing to show before a run's first hand, or for untagged runs", () => {
    const entries = newestFirst(hand("a", 1, 2, 100, "r1"));
    expect(latestRun(entries, clock + 10)).toBeNull();
    const legacy = toEntry(
      {
        outcome: "WIN",
        wagered: 2,
        returned: 4,
        details: { martingale: { set: "l", step: 1, bet: 2, cap: 100 } },
      },
      clock++
    );
    expect(latestRun([legacy])).toBeNull();
  });
});

describe("MartingaleView", () => {
  const settings = () => ({
    ...defaultSettings().games.blackjack,
    martingale: true,
    baseBet: 25,
    maxBet: 200,
  });

  it("shows the set in progress with the next bet and the distance to the cap", () => {
    const view = new MartingaleView();
    const start = clock;
    view.render(
      newestFirst(
        hand("e", 1, -25, 200, "run1", 25),
        hand("e", 2, -50, 200, "run1", 25)
      ),
      { sessionStartedAt: start, gameSettings: settings() }
    );
    const text = view.element.textContent!;
    expect(text).toContain(
      "Set in progress: step 3 next, -75 βytes so far over 2 hands. Next bet 100"
    );
    // Lose 100 (down 175, needs 200: allowed), lose 200 (would need 400): reset
    expect(text).toContain(
      "cap 200: the set resets after 2 more losses in a row"
    );
    expect(text).toContain("In progress");
  });

  it("summarizes the last run, explains an abandoned set, and leaves older runs out", () => {
    const view = new MartingaleView();
    view.render(
      newestFirst(
        hand("old", 1, 2, 100, "r0"),
        hand("f", 1, -2),
        hand("f", 2, 4),
        hand("g", 1, -2)
      ),
      {
        sessionStartedAt: null,
        gameSettings: settings(),
      }
    );
    const text = view.element.textContent!;
    expect(text).toContain("Start the bot to begin a set at 25 βytes.");
    expect(text).toContain("Last run (started");
    expect(text).toContain(
      "3 hands): 2 sets: 1 recovered (50% of finished), 1 abandoned"
    );
    expect(text).toContain(
      "The last set is abandoned because the run stopped (you pressed Stop, a stop-loss or take-profit was hit, or an error) after 1 hand of it, before the win that ends a set. It finished -2 βytes."
    );
    expect(view.element.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(text).toContain("Abandoned");
    expect(text).toContain("Recovered");
  });

  it("lists every set of the run in a scrolling box", () => {
    const view = new MartingaleView();
    const sets = Array.from({ length: 45 }, (_, i) => hand(`s${i}`, 1, 2));
    view.render(newestFirst(...sets), {
      sessionStartedAt: null,
      gameSettings: settings(),
    });
    const scroll = view.element.querySelector(".hfgs-mg-scroll")!;
    expect(scroll.querySelectorAll("tbody tr")).toHaveLength(45);
    expect(view.css).toMatch(
      /\.hfgs-mg-scroll \{ max-height: \d+px; overflow-y: auto; \}/
    );
    expect(view.css).toMatch(/thead th \{ position: sticky; top: 0;/);
  });

  it("is only shown with martingale on", () => {
    const view = new MartingaleView();
    expect(view.visible({ martingale: true })).toBe(true);
    expect(view.visible({ martingale: false })).toBe(false);
  });
});
