import fs from "fs";
import path from "path";
import { HfClient } from "../../core/HfClient";
import { PageState } from "../../core/pageBridge";
import { StepCancelled } from "../../core/Runner";
import { defaultSettings } from "../../settings";
import { PageDisplay } from "../engine";
import { BlackjackSettings } from "./definition";
import {
  blackjackBot,
  BjGameState,
  BjResponse,
  createBlackjackEngine,
  formatCards,
  lossesToReset,
  nextBet,
  outcomeLabel,
  settle,
} from "./engine";

const FIXTURES = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "fixtures",
  "responses"
);
const fixture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));

/** A client that expects these actions in order and answers each with a response. */
function scriptedClient(script: { action: string; response: BjResponse }[]) {
  const requests: { action: string; form: Record<string, string | number> }[] =
    [];
  const client = {
    post: async (url: string, form: Record<string, string | number>) => {
      const action = new URL(url, "https://hackforums.net").searchParams.get(
        "action"
      )!;
      requests.push({ action, form });
      const step = script.shift();
      if (!step) throw new Error(`Unexpected ${action}`);
      if (step.action !== action)
        throw new Error(`Expected ${step.action}, got ${action}`);
      return step.response;
    },
  };
  return { client: client as unknown as HfClient, requests, remaining: script };
}

function settings(
  overrides: Partial<BlackjackSettings> = {}
): BlackjackSettings {
  return {
    ...(defaultSettings().games.blackjack as unknown as BlackjackSettings),
    ...overrides,
  };
}

function engineWith(
  script: { action: string; response: BjResponse }[],
  options: {
    settings?: Partial<BlackjackSettings>;
    page?: Partial<PageState>;
    display?: PageDisplay | null;
    step?: (label: string, startsRound: boolean) => Promise<void>;
  } = {}
) {
  const { client, requests, remaining } = scriptedClient(script);
  const page: PageState = {
    postKey: "k",
    windowId: "1",
    openGameState: null,
    blackjackPayout: 2.5,
    machineName: null,
    ...options.page,
  };
  const status = jest.fn();
  let current = settings(options.settings);
  const engine = createBlackjackEngine({
    client,
    page,
    gameSettings: () => current as unknown as Record<string, number | boolean>,
    status,
    display: () => options.display ?? null,
    step: options.step,
  });
  return {
    engine,
    requests,
    remaining,
    page,
    status,
    setSettings: (s: Partial<BlackjackSettings>) => (current = settings(s)),
  };
}

let nextId = 100;
/** A synthetic HF response in the captured shape. */
function state(
  partial: Partial<BjGameState> & Pick<BjGameState, "hand1" | "dealer">
): BjResponse {
  return {
    success: true,
    balance: 1000,
    data: {
      game_id: "g1",
      action_id: String(nextId++),
      bet: "2.000000",
      is_split: "0",
      turn: "hand1",
      outcome1: null,
      outcome2: null,
      ended: "0",
      payout: null,
      ...partial,
    },
  };
}
const hand = (action: string, cards: string[]) => ({
  action,
  hand_cards: cards,
});

describe("blackjack engine", () => {
  it("click-per-action mode: waits for a click before the deal and each action, labeled with the bot's pick", async () => {
    const steps: string[] = [];
    const { engine, requests } = engineWith(
      [
        { action: "deal", response: fixture("013-deal.json").response },
        { action: "split", response: fixture("014-split.json").response },
        { action: "hit", response: fixture("015-hit.json").response },
        { action: "stand", response: fixture("017-stand.json").response },
      ],
      {
        step: async (label, startsRound) => {
          // Each click comes before its request
          steps.push(
            `${label}${startsRound ? " (first)" : ""}@${requests.length}`
          );
        },
      }
    );
    await engine.playRound({ stopRequested: false });
    expect(steps).toEqual([
      "Deal 25 βytes (first)@0",
      "Split@1",
      "Hit@2",
      "Stand@3",
    ]);
  });

  it("click-per-action mode: a Stop before the deal sends nothing", async () => {
    const { engine, requests } = engineWith([], {
      step: async () => {
        throw new StepCancelled();
      },
    });
    await expect(
      engine.playRound({ stopRequested: false })
    ).rejects.toBeInstanceOf(StepCancelled);
    expect(requests).toEqual([]);
  });

  it("replays the captured split hand: A,A vs 4 → split, hit A,4, stand on soft 18", async () => {
    const deal = fixture("013-deal.json");
    const split = fixture("014-split.json");
    const hit = fixture("015-hit.json");
    const stand = fixture("017-stand.json");
    const { engine, requests, remaining } = engineWith([
      { action: "deal", response: deal.response },
      { action: "split", response: split.response },
      { action: "hit", response: hit.response },
      { action: "stand", response: stand.response },
    ]);

    const result = await engine.playRound({ stopRequested: false });

    expect(remaining).toHaveLength(0);
    expect(requests.map((r) => r.action)).toEqual([
      "deal",
      "split",
      "hit",
      "stand",
    ]);
    // Each action sends the game and the latest action id, like HF's own client did
    expect(requests[1].form).toEqual({
      gameId: "557620951",
      actionId: deal.response.data.action_id,
    });
    expect(requests[2].form.actionId).toBe(split.response.data.action_id);
    expect(requests[3].form.actionId).toBe(hit.response.data.action_id);
    expect(result).toMatchObject({
      outcome: "WIN-BLACKJACK / TIE",
      wagered: 4,
      returned: 7,
      balance: 2880,
      details: { split: true, doubled: false },
    });
  });

  it("settles the captured double: 4 staked, 8 returned", () => {
    const result = settle(fixture("019-double.json").response.data, 2884);
    expect(result).toMatchObject({
      outcome: "WIN (double)",
      wagered: 4,
      returned: 8,
    });
  });

  it("records HF's FOLD (a bust) as BUST, split hands too", () => {
    const busted = {
      ...fixture("005-stand.json").response.data,
      outcome1: "FOLD",
    };
    expect(settle(busted).outcome).toBe("BUST");
    expect(outcomeLabel("FOLD")).toBe("BUST");
    expect(outcomeLabel("LOSE")).toBe("LOSE");
    expect(outcomeLabel(null)).toBe("UNKNOWN");
  });

  it("settles a captured loss and a captured win", () => {
    expect(settle(fixture("005-stand.json").response.data)).toMatchObject({
      outcome: "LOSE",
      wagered: 2,
      returned: 0,
    });
    expect(settle(fixture("007-stand.json").response.data)).toMatchObject({
      outcome: "WIN",
      wagered: 2,
      returned: 4,
    });
  });

  it("doubles 11 vs 6 and stops after the one card", async () => {
    const { engine, requests } = engineWith([
      {
        action: "deal",
        response: state({
          hand1: hand("START", ["5c", "6d"]),
          dealer: hand("START", ["6h", "XX"]),
        }),
      },
      {
        action: "double",
        response: state({
          turn: "ended",
          ended: "1",
          outcome1: "WIN",
          outcome2: "",
          payout: "8.000000",
          hand1: hand("DOUBLE", ["5c", "6d", "10s"]),
          dealer: hand("HIT", ["6h", "10c", "8d"]),
        }),
      },
    ]);
    const result = await engine.playRound({ stopRequested: false });
    expect(requests.map((r) => r.action)).toEqual(["deal", "double"]);
    expect(result).toMatchObject({
      wagered: 4,
      returned: 8,
      details: { doubled: true },
    });
  });

  it("surrenders 16 vs 10 on the first decision", async () => {
    const { engine, requests } = engineWith([
      {
        action: "deal",
        response: state({
          hand1: hand("START", ["10c", "6d"]),
          dealer: hand("START", ["13h", "XX"]),
        }),
      },
      {
        action: "surrender",
        response: state({
          turn: "ended",
          ended: "1",
          outcome1: "SURRENDER",
          outcome2: "",
          payout: "1.000000",
          hand1: hand("SURRENDER", ["10c", "6d"]),
          dealer: hand("START", ["13h", "7c"]),
        }),
      },
    ]);
    const result = await engine.playRound({ stopRequested: false });
    expect(requests.map((r) => r.action)).toEqual(["deal", "surrender"]);
    expect(result).toMatchObject({
      outcome: "SURRENDER",
      wagered: 2,
      returned: 1,
    });
  });

  it("only hits or stands after the first decision", async () => {
    // 2,3 vs 6: hit to 2,3,6 = 11, which would double on the deal but can't now
    const { engine, requests } = engineWith([
      {
        action: "deal",
        response: state({
          hand1: hand("START", ["2c", "3d"]),
          dealer: hand("START", ["6h", "XX"]),
        }),
      },
      {
        action: "hit",
        response: state({
          hand1: hand("HIT", ["2c", "3d", "6s"]),
          dealer: hand("START", ["6h", "XX"]),
        }),
      },
      {
        action: "hit",
        response: state({
          hand1: hand("HIT", ["2c", "3d", "6s", "9h"]),
          dealer: hand("START", ["6h", "XX"]),
        }),
      },
      {
        action: "stand",
        response: state({
          turn: "ended",
          ended: "1",
          outcome1: "WIN",
          outcome2: "",
          payout: "4.000000",
          hand1: hand("STAND", ["2c", "3d", "6s", "9h"]),
          dealer: hand("HIT", ["6h", "10c", "9d"]),
        }),
      },
    ]);
    await engine.playRound({ stopRequested: false });
    expect(requests.map((r) => r.action)).toEqual([
      "deal",
      "hit",
      "hit",
      "stand",
    ]);
  });

  it("records a hand that ends on the deal (player blackjack) without acting", async () => {
    const { engine, requests } = engineWith([
      {
        action: "deal",
        response: state({
          turn: "ended",
          ended: "1",
          outcome1: "WIN-BLACKJACK",
          outcome2: "",
          payout: "5.000000",
          hand1: hand("BLACKJACK", ["1c", "13d"]),
          dealer: hand("START", ["9h", "7c"]),
        }),
      },
    ]);
    const result = await engine.playRound({ stopRequested: false });
    expect(requests).toHaveLength(1);
    expect(result).toMatchObject({
      outcome: "WIN-BLACKJACK",
      wagered: 2,
      returned: 5,
    });
  });

  it("finishes an unfinished game from page load instead of dealing, once", async () => {
    const open = state({
      hand1: hand("START", ["10c", "9d"]),
      dealer: hand("START", ["7h", "XX"]),
    }).data;
    const { engine, requests, page } = engineWith(
      [
        {
          action: "stand",
          response: state({
            turn: "ended",
            ended: "1",
            outcome1: "WIN",
            outcome2: "",
            payout: "4.000000",
            hand1: hand("STAND", ["10c", "9d"]),
            dealer: hand("HIT", ["7h", "10s"]),
          }),
        },
        {
          action: "deal",
          response: state({
            turn: "ended",
            ended: "1",
            outcome1: "LOSE",
            outcome2: "",
            payout: "0.000000",
            hand1: hand("STAND", ["10c", "7d"]),
            dealer: hand("START", ["10h", "1c"]),
          }),
        },
      ],
      { page: { openGameState: open as unknown as Record<string, unknown> } }
    );
    await engine.playRound({ stopRequested: false });
    expect(requests[0]).toEqual({
      action: "stand",
      form: { gameId: "g1", actionId: open.action_id },
    });
    expect(page.openGameState).toBeNull();
    await engine.playRound({ stopRequested: false });
    expect(requests[1].action).toBe("deal");
  });

  it("stops a hand that never ends", async () => {
    const endless = Array.from({ length: 20 }, () => ({
      action: "hit",
      response: state({
        hand1: hand("HIT", ["2c", "2d"]),
        dealer: hand("START", ["6h", "XX"]),
      }),
    }));
    const { engine } = engineWith([
      {
        action: "deal",
        response: state({
          hand1: hand("START", ["2c", "3d"]),
          dealer: hand("START", ["10h", "XX"]),
        }),
      },
      ...endless,
    ]);
    await expect(engine.playRound({ stopRequested: false })).rejects.toThrow(
      "too many actions"
    );
  });

  it("shows each decision in the panel", async () => {
    const { engine, status } = engineWith([
      {
        action: "deal",
        response: state({
          hand1: hand("START", ["12h", "6s"]),
          dealer: hand("START", ["1c", "XX"]),
        }),
      },
      {
        action: "surrender",
        response: state({
          turn: "ended",
          ended: "1",
          outcome1: "SURRENDER",
          outcome2: "",
          payout: "1.000000",
          hand1: hand("SURRENDER", ["12h", "6s"]),
          dealer: hand("START", ["1c", "8h"]),
        }),
      },
    ]);
    await engine.playRound({ stopRequested: false });
    expect(status).toHaveBeenCalledWith("Hand: Q♥ 6♠ vs A♣ → surrender");
  });
});

describe("martingale", () => {
  const on = settings({
    martingale: true,
    baseBet: 25,
    maxBet: 125,
  });

  it("uses the base bet when off, first, or after a win", () => {
    expect(nextBet(settings({ baseBet: 30 }), 40, -40)).toBe(30);
    expect(nextBet(on, null, null)).toBe(25);
    expect(nextBet(on, 100, 100)).toBe(25);
  });

  it("doubles after a loss, holds on a push, and starts over past the cap", () => {
    expect(nextBet(on, 25, -25)).toBe(50);
    expect(nextBet(on, 50, -50)).toBe(100);
    expect(nextBet(on, 100, 0)).toBe(100);
    // Doubling to 200 would go past the cap of 125: back to the base bet
    expect(nextBet(on, 100, -100)).toBe(25);
    // Exactly the cap is still allowed
    expect(nextBet({ ...on, maxBet: 200 }, 100, -100)).toBe(200);
  });

  it("never drops below the base bet", () => {
    expect(nextBet({ ...on, baseBet: 30, maxBet: 25 }, 30, -30)).toBe(30);
  });

  it("doubles the bet, not what a lost double or split cost", () => {
    const wide = { ...on, baseBet: 25, maxBet: 650 };
    // The 160 hand was doubled and lost 320: the next bet is still 320
    expect(nextBet(wide, 160, -320)).toBe(320);
    expect(nextBet({ ...wide, maxBet: 300 }, 160, -320)).toBe(25);
  });

  it("keeps doubling after a lost double, so a win can leave the set short", async () => {
    const lostDouble = state({
      turn: "ended",
      ended: "1",
      outcome1: "LOSE",
      outcome2: "",
      payout: "0.000000",
      bet: "25.000000",
      hand1: hand("DOUBLE", ["6c", "5d", "2h"]),
      dealer: hand("START", ["10h", "9c"]),
    });
    const ended = (outcome: string, bet: number, payout: number) =>
      state({
        turn: "ended",
        ended: "1",
        outcome1: outcome,
        outcome2: "",
        payout: `${payout}.000000`,
        bet: `${bet}.000000`,
        hand1: hand("STAND", ["10c", "7d"]),
        dealer: hand("START", ["10h", "9c"]),
      });
    const { engine, requests } = engineWith(
      [
        { action: "deal", response: lostDouble },
        { action: "deal", response: ended("LOSE", 50, 0) },
        { action: "deal", response: ended("WIN", 100, 200) },
        { action: "deal", response: ended("LOSE", 25, 0) },
      ],
      { settings: { martingale: true, baseBet: 25, maxBet: 2500 } }
    );
    const nets = [];
    for (let i = 0; i < 4; i++) {
      const played = await engine.playRound({ stopRequested: false });
      nets.push(played.returned - played.wagered);
    }
    // 25 (doubled, lost 50), 50, then 100 wins: the set ends even, not up 25
    expect(requests.map((r) => r.form.bet)).toEqual([25, 50, 100, 25]);
    expect(nets.slice(0, 3).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it("raises the next deal after a lost hand", async () => {
    const loss = (cards: string[], bet: number) =>
      state({
        turn: "ended",
        ended: "1",
        outcome1: "LOSE",
        outcome2: "",
        payout: "0.000000",
        bet: `${bet}.000000`,
        hand1: hand("STAND", cards),
        dealer: hand("START", ["10h", "1c"]),
      });
    const { engine, requests } = engineWith(
      [
        { action: "deal", response: loss(["10c", "7d"], 25) },
        { action: "deal", response: loss(["10c", "8d"], 50) },
        { action: "deal", response: loss(["10c", "9d"], 100) },
      ],
      {
        settings: {
          martingale: true,
          baseBet: 25,
          maxBet: 2500,
        },
      }
    );
    await engine.playRound({ stopRequested: false });
    await engine.playRound({ stopRequested: false });
    await engine.playRound({ stopRequested: false });
    expect(requests.map((r) => r.form.bet)).toEqual([25, 50, 100]);
  });
});

describe("surrender near a martingale reset", () => {
  const deal = {
    action: "deal",
    response: state({
      hand1: hand("START", ["10c", "6d"]),
      dealer: hand("START", ["13h", "XX"]),
    }),
  };
  const ended = (action: string, outcome: string, payout: string) => ({
    action,
    response: state({
      turn: "ended",
      ended: "1",
      outcome1: outcome,
      outcome2: "",
      payout,
      hand1: hand(action === "surrender" ? "SURRENDER" : "HIT", [
        "10c",
        "6d",
        ...(action === "hit" ? ["4s"] : []),
      ]),
      dealer: hand("START", ["13h", "7c"]),
    }),
  });

  it("still surrenders 16 vs 10 further from a reset", async () => {
    // 25, 50, 100 before a reset: 3 losses left, more than 2
    const { engine, requests } = engineWith(
      [deal, ended("surrender", "SURRENDER", "1.000000")],
      { settings: { martingale: true, baseBet: 25, maxBet: 125 } }
    );
    await engine.playRound({ stopRequested: false });
    expect(requests.map((r) => r.action)).toEqual(["deal", "surrender"]);
  });

  it("plays 16 vs 10 out (hits) on the last 2 hands before a reset", async () => {
    // 25, 50 before a reset: the first hand is already within 2 losses
    const { engine, requests } = engineWith(
      [deal, ended("hit", "WIN", "4.000000")],
      { settings: { martingale: true, baseBet: 25, maxBet: 50 } }
    );
    await engine.playRound({ stopRequested: false });
    expect(requests.map((r) => r.action)).toEqual(["deal", "hit"]);
  });

  it("surrenders as usual with martingale off", async () => {
    const { engine, requests } = engineWith(
      [deal, ended("surrender", "SURRENDER", "1.000000")],
      { settings: { martingale: false, baseBet: 25, maxBet: 50 } }
    );
    await engine.playRound({ stopRequested: false });
    expect(requests.map((r) => r.action)).toEqual(["deal", "surrender"]);
  });
});

describe("losses left before a martingale reset", () => {
  it("counts them from a bet", () => {
    const s = settings({ martingale: true, baseBet: 25, maxBet: 125 });
    // 25, 50, 100 can be bet; doubling past 100 would go over the cap of 125
    expect(lossesToReset(s, 25)).toBe(3);
    expect(lossesToReset(s, 100)).toBe(1);
    // At HF's table maximum: 25 up to 3200
    expect(lossesToReset({ ...s, maxBet: 5000 }, 25)).toBe(8);
  });
});

describe("martingale reset at the cap", () => {
  const lost = (bet: number) =>
    state({
      turn: "ended",
      ended: "1",
      outcome1: "LOSE",
      outcome2: "",
      payout: "0.000000",
      bet: `${bet}.000000`,
      hand1: hand("STAND", ["10c", "7d"]),
      dealer: hand("START", ["10h", "9c"]),
    });

  it("ends the set when winning it back would take more than the cap, and starts over", async () => {
    const { engine, requests } = engineWith(
      [
        { action: "deal", response: lost(25) },
        { action: "deal", response: lost(50) },
        { action: "deal", response: lost(100) },
        { action: "deal", response: lost(25) },
      ],
      { settings: { martingale: true, baseBet: 25, maxBet: 125 } }
    );
    const played = [];
    for (let i = 0; i < 4; i++)
      played.push(await engine.playRound({ stopRequested: false }));
    // Down 175 after the 100: winning it back takes 200, over the cap of 125
    expect(requests.map((r) => r.form.bet)).toEqual([25, 50, 100, 25]);
    const tags = played.map(
      (p) =>
        p.details!.martingale as { set: string; step: number; reset?: boolean }
    );
    expect(tags.map((t) => t.reset ?? false)).toEqual([
      false,
      false,
      true,
      false,
    ]);
    expect(tags.map((t) => t.step)).toEqual([1, 2, 3, 1]);
    expect(tags[3].set).not.toBe(tags[2].set);
    // The reset ends the set, so it counts as a round
    expect(played.map((p) => p.continues)).toEqual([true, true, false, true]);
  });
});

describe("martingale set tags", () => {
  const ended = (outcome: string, payout: string, bet: number) =>
    state({
      turn: "ended",
      ended: "1",
      outcome1: outcome,
      outcome2: "",
      payout,
      bet: `${bet}.000000`,
      hand1: hand("STAND", ["10c", "8d"]),
      dealer: hand("START", ["10h", "9c"]),
    });

  it("tags each hand with its set and step; a win ends the set, a push doesn't", async () => {
    const { engine } = engineWith(
      [
        { action: "deal", response: ended("LOSE", "0", 25) },
        { action: "deal", response: ended("TIE", "50", 50) },
        { action: "deal", response: ended("WIN", "100", 50) },
        { action: "deal", response: ended("LOSE", "0", 25) },
      ],
      { settings: { martingale: true, baseBet: 25, maxBet: 2500 } }
    );
    const tags = [];
    const continues = [];
    for (let i = 0; i < 4; i++) {
      const played = await engine.playRound({ stopRequested: false });
      tags.push(played.details!.martingale);
      continues.push(played.continues);
    }
    // The loss and the push keep the set going; the win ends it
    expect(continues).toEqual([true, true, false, true]);
    expect(tags.map((t) => (t as { step: number }).step)).toEqual([1, 2, 3, 1]);
    expect(tags.map((t) => (t as { bet: number }).bet)).toEqual([
      25, 50, 50, 25,
    ]);
    const sets = tags.map((t) => (t as { set: string }).set);
    expect(sets[0]).toBe(sets[2]);
    expect(sets[3]).not.toBe(sets[0]);
    expect(tags[0]).toMatchObject({ cap: 2500 });
    // One run for the whole session
    const runs = new Set(tags.map((t) => (t as { run: string }).run));
    expect(runs.size).toBe(1);
    expect([...runs][0]).toEqual(expect.any(String));
  });

  it("doesn't tag hands when martingale is off", async () => {
    const { engine } = engineWith([
      { action: "deal", response: ended("LOSE", "0", 25) },
    ]);
    const result = await engine.playRound({ stopRequested: false });
    expect(result.details!.martingale).toBeUndefined();
    expect(result.continues).toBe(false);
  });
});

describe("blackjack on HF's page", () => {
  it("draws each response on the page, with the bet on the deal, before the next action", async () => {
    const deal = fixture("013-deal.json").response;
    const split = fixture("014-split.json").response;
    const hit = fixture("015-hit.json").response;
    const stand = fixture("017-stand.json").response;
    const order: string[] = [];
    const display = jest.fn(async (action: string) => {
      order.push(`show ${action}`);
    });
    const { engine, requests } = engineWith(
      [
        { action: "deal", response: deal },
        { action: "split", response: split },
        { action: "hit", response: hit },
        { action: "stand", response: stand },
      ],
      { display }
    );
    const post = requests.push.bind(requests);
    requests.push = (...items) => {
      order.push(`post ${items[0].action}`);
      return post(...items);
    };
    await engine.playRound({ stopRequested: false });
    expect(display.mock.calls).toEqual([
      ["deal", deal, 25],
      ["split", split, null],
      ["hit", hit, null],
      ["stand", stand, null],
    ]);
    expect(order).toEqual([
      "post deal",
      "show deal",
      "post split",
      "show split",
      "post hit",
      "show hit",
      "post stand",
      "show stand",
    ]);
  });

  it("settles hands played by hand once they end, and ignores unfinished ones", () => {
    const fromPage = blackjackBot.fromPage!;
    expect(
      fromPage("ended", fixture("019-double.json").response, null)
    ).toMatchObject({ outcome: "WIN (double)", wagered: 4, returned: 8 });
    expect(
      fromPage("ended", fixture("013-deal.json").response, null)
    ).toBeNull();
    expect(fromPage("ended", { success: false }, null)).toBeNull();
    expect(fromPage("ended", null, null)).toBeNull();
  });
});

describe("blackjack bot", () => {
  it("summarizes the session before it starts", () => {
    const values = (s: Partial<BlackjackSettings>) =>
      settings(s) as unknown as Record<string, number | boolean>;
    expect(
      blackjackBot.summarize(values({ gamesPerSession: 10, baseBet: 30 }))
    ).toBe("Play 10 hands at 30 βytes?");
    expect(
      blackjackBot.summarize(
        values({
          runUntilStopped: true,
          martingale: true,
          maxBet: 50,
        })
      )
    ).toBe(
      "Play until stopped at 25 βytes, martingale up to 50. Each set keeps going until a win, or resets if doubling would go past 50?"
    );
    expect(
      blackjackBot.summarize(values({ gamesPerSession: 1, martingale: true }))
    ).toBe(
      "Play 1 set at 25 βytes, martingale up to 3200. Each set keeps going until a win, or resets if doubling would go past 3200?"
    );
  });

  it("says how many sets and hands a martingale session played", () => {
    const values = (s: Partial<BlackjackSettings>) =>
      settings(s) as unknown as Record<string, number | boolean>;
    expect(blackjackBot.describeRounds!(10, 10, values({}))).toBe(
      "Finished 10 hands."
    );
    expect(
      blackjackBot.describeRounds!(10, 23, values({ martingale: true }))
    ).toBe("Finished 10 sets (23 hands).");
    expect(
      blackjackBot.describeRounds!(1, 1, values({ martingale: true }))
    ).toBe("Finished 1 set (1 hand).");
  });

  it("formats HF cards", () => {
    expect(formatCards(["1s", "10d", "11c", "12h", "13s", "XX"])).toBe(
      "A♠ 10♦ J♣ Q♥ K♠ ?"
    );
  });
});

describe("martingale defaults", () => {
  it("cap the default set at 3200: the last double from 25 under HF's 5000 maximum", () => {
    const s = settings({ martingale: true });
    expect(s.baseBet).toBe(25);
    expect(s.maxBet).toBe(3200);
    // 25, 50, 100, 200, 400, 800, 1600, 3200, then a reset
    expect(lossesToReset(s, 25)).toBe(8);
    expect(nextBet(s, 1600, -1600)).toBe(3200);
    expect(nextBet(s, 3200, -3200)).toBe(25);
  });
});
