import { blackjack } from "./games/blackjack/definition";
import { slots } from "./games/slots/definition";
import { GameDefinition } from "./games/types";
import {
  autoPlays,
  loadUnlocks,
  normalizeUnlocks,
  saveUnlocks,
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
