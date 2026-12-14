import { blackjack } from "./games/blackjack/definition";
import { slots } from "./games/slots/definition";
import { GameDefinition } from "./games/types";
import { defaultSettings } from "./settings";
import {
  autoPlays,
  loadUnlocks,
  normalizeUnlocks,
  playValues,
  saveUnlocks,
  visibleSettings,
} from "./unlocks";

const bj = blackjack as unknown as GameDefinition;
const sl = slots as unknown as GameDefinition;

describe("unlocks", () => {
  it("are all off unless stored as true", async () => {
    expect(normalizeUnlocks(undefined)).toEqual({ blackjackBot: false });
    expect(normalizeUnlocks({ blackjackBot: "yes", other: true })).toEqual({
      blackjackBot: false,
    });
    expect(await loadUnlocks()).toEqual({ blackjackBot: false });
    await saveUnlocks({ blackjackBot: true });
    expect(await loadUnlocks()).toEqual({ blackjackBot: true });
  });

  it("gate blackjack's auto-play, not slots'", () => {
    expect(autoPlays(bj, { blackjackBot: false })).toBe(false);
    expect(autoPlays(bj, { blackjackBot: true })).toBe(true);
    expect(autoPlays(sl, { blackjackBot: false })).toBe(true);
  });
});

describe("click-per-action settings", () => {
  const values = {
    ...defaultSettings().games.blackjack,
    confirmStart: true,
    actionDelayMs: 5000,
    baseBet: 7,
  };

  it("hide Confirm start and Action delay only while blackjack is locked", () => {
    const ids = (blackjackBot: boolean) =>
      visibleSettings(bj, { blackjackBot }).map((s) => s.id);
    expect(ids(false)).not.toContain("confirmStart");
    expect(ids(false)).not.toContain("actionDelayMs");
    expect(ids(false)).toEqual(
      expect.arrayContaining(["headless", "martingale", "maxBet", "baseBet"])
    );
    expect(ids(true)).toEqual(bj.settings.map((s) => s.id));
    expect(visibleSettings(sl, { blackjackBot: false })).toBe(sl.settings);
  });

  it("play with no confirm and HF's minimum delay while locked", () => {
    expect(playValues(bj, values, { blackjackBot: false })).toEqual({
      ...values,
      confirmStart: false,
      actionDelayMs: 2000,
    });
    expect(playValues(bj, values, { blackjackBot: true })).toBe(values);
  });
});
