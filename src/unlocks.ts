/**
 * Hidden unlocks: features that are off for everyone unless switched on from
 * the settings page's hidden Experimental card (click the version number 7
 * times). Stored apart from the settings, so resetting the settings or
 * importing them doesn't change them.
 *
 * Today there's one: blackjack's full auto-play. Without it the blackjack bot
 * still picks every bet and action (martingale included), but each request to
 * HF waits for a click.
 */

import { getItem, setItem, STORAGE_KEYS } from "./core/storage";
import { GameDefinition } from "./games/types";
import { SettingDefinition, SettingValues } from "./settings/definitions";

export interface Unlocks {
  /** Blackjack plays hands on its own, without a click for each request. */
  blackjackBot: boolean;
}

export type UnlockId = keyof Unlocks;

export const DEFAULT_UNLOCKS: Unlocks = { blackjackBot: false };

/** The settings page's Experimental card, one row per unlock. */
export const UNLOCK_LABELS: Record<
  UnlockId,
  { label: string; description: string }
> = {
  blackjackBot: {
    label: "Blackjack auto-play",
    description:
      "Let the blackjack bot play hands on its own, without a click for each deal and action.",
  },
};

/** Valid unlocks from anything stored: only `true` turns one on. */
export function normalizeUnlocks(stored: unknown): Unlocks {
  const source = (stored && typeof stored === "object" ? stored : {}) as Record<
    string,
    unknown
  >;
  return Object.fromEntries(
    Object.keys(DEFAULT_UNLOCKS).map((id) => [id, source[id] === true])
  ) as unknown as Unlocks;
}

export async function loadUnlocks(): Promise<Unlocks> {
  return normalizeUnlocks(await getItem(STORAGE_KEYS.unlocks));
}

export async function saveUnlocks(unlocks: Unlocks): Promise<void> {
  await setItem(STORAGE_KEYS.unlocks, normalizeUnlocks(unlocks));
}

/** Call `listener` whenever the unlocks change (from the settings page). */
export function watchUnlocks(listener: (unlocks: Unlocks) => void): () => void {
  const onChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string
  ) => {
    const change = changes[STORAGE_KEYS.unlocks];
    if (area === "local" && change) listener(normalizeUnlocks(change.newValue));
  };
  chrome.storage.onChanged.addListener(onChanged);
  return () => chrome.storage.onChanged.removeListener(onChanged);
}

function isOn(unlock: string | undefined, unlocks: Unlocks): boolean {
  return !unlock || unlocks[unlock as UnlockId] === true;
}

/**
 * Whether the game's bot plays on its own. False: it picks every bet and
 * action, but waits for a click before each request to HF.
 */
export function autoPlays(game: GameDefinition, unlocks: Unlocks): boolean {
  return isOn(game.autoPlayUnlock, unlocks);
}

/**
 * The game's settings to show: in click-per-action mode, those that only
 * matter while the bot plays on its own (Confirm start, Action delay) are left
 * out.
 */
export function visibleSettings(
  game: GameDefinition,
  unlocks: Unlocks
): SettingDefinition<SettingValues>[] {
  if (autoPlays(game, unlocks)) return game.settings;
  return game.settings.filter(
    (definition) => definition.clickModeValue === undefined
  );
}

/**
 * The values the bot plays with: in click-per-action mode, the hidden
 * settings take their click-mode value (no confirm, HF's minimum delay).
 */
export function playValues(
  game: GameDefinition,
  values: SettingValues,
  unlocks: Unlocks
): SettingValues {
  if (autoPlays(game, unlocks)) return values;
  const fixed = game.settings.filter(
    (definition) => definition.clickModeValue !== undefined
  );
  if (!fixed.length) return values;
  return {
    ...values,
    ...Object.fromEntries(
      fixed.map((definition) => [definition.id, definition.clickModeValue!])
    ),
  };
}
