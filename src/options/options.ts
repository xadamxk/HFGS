import { el } from "../core/Dom";
import { loadHistory } from "../core/history";
import { GAMES } from "../games/registry";
import {
  download,
  HACKGAME_HISTORY,
  HistorySection,
  renderHistorySection,
} from "./history";
import { SettingValues } from "../settings/definitions";
import { settingsForm } from "../settings/form";
import { HACKGAME_SETTINGS, HackGameSettings } from "../hackgame/settings";
import { jobsView, JobsView } from "../hackgame/jobsView";
import {
  BET_GROUP,
  BOT_GROUP_INTROS,
  DISPLAY_GROUP,
} from "../games/botSettings";
import {
  HfgsSettings,
  defaultSettings,
  loadSettings,
  saveSettings,
  watchSettings,
} from "../settings";
import {
  loadUnlocks,
  saveUnlocks,
  UNLOCK_LABELS,
  UnlockId,
  Unlocks,
  visibleSettings,
} from "../unlocks";

/**
 * The settings page: a section per game (each with its own bot settings) and
 * one for the Hack Game, all
 * generated from their definitions and saved as soon as anything changes. Open
 * game pages pick changes up right away (see watchSettings).
 */
export async function renderOptions(root: HTMLElement): Promise<void> {
  let settings = await loadSettings();
  const unlocks = await loadUnlocks();
  const status = el("p", { class: "status", role: "status" });
  let statusTimer: ReturnType<typeof setTimeout> | undefined;

  const showStatus = (message: string, isError = false) => {
    status.textContent = message;
    status.classList.toggle("error", isError);
    clearTimeout(statusTimer);
    if (!isError) {
      statusTimer = setTimeout(() => (status.textContent = ""), 2500);
    }
  };

  const persist = async (next: HfgsSettings) => {
    settings = next;
    try {
      await saveSettings(settings);
      showStatus("Saved.");
    } catch (error) {
      showStatus(`Couldn't save: ${(error as Error)?.message}`, true);
    }
  };

  const gameForms = new Map<string, ReturnType<typeof settingsForm>>();
  const gameForm = (game: (typeof GAMES)[number]) => {
    const form = settingsForm(
      game.id,
      visibleSettings(game, unlocks),
      settings.games[game.id],
      (change) =>
        persist({
          ...settings,
          games: {
            ...settings.games,
            [game.id]: { ...settings.games[game.id], ...change },
          },
        }),
      {
        // A card per group, the display settings first; the game's rules go
        // under its bet
        title: BET_GROUP,
        firstGroups: [DISPLAY_GROUP],
        intros: { ...BOT_GROUP_INTROS, [BET_GROUP]: game.description },
      }
    );
    gameForms.set(game.id, form);
    return form.element;
  };
  const gameSections = GAMES.map((game) =>
    el("section", { class: "cards", "data-game": game.id }, gameForm(game))
  );

  const hackgameForm = settingsForm(
    "hackgame",
    HACKGAME_SETTINGS,
    settings.hackgame as unknown as SettingValues,
    (change) =>
      persist({
        ...settings,
        hackgame: { ...settings.hackgame, ...change } as HackGameSettings,
      })
  );
  activeJobs?.dispose();
  activeJobs = jobsView();
  const hackgameSection = el(
    "section",
    { class: "cards", "data-game": "hackgame" },
    [
      el("div", { class: "card" }, [
        el("h2", null, "Hack Game"),
        el(
          "p",
          { class: "description intro" },
          "Plays the Small Hack Job you picked in HF's list whenever the cooldown is over, pauses when power runs low and starts again once the battery has recharged. Start and stop it from the panel on any Hack Game page, or, with Run in background off, play one job at a time from the status card's Hack button."
        ),
        activeJobs.element,
      ]),
      hackgameForm.element,
    ]
  );

  const reset = el("button", { type: "button", class: "secondary" }, [
    "Reset all settings to defaults",
  ]);
  reset.addEventListener("click", async () => {
    await persist(defaultSettings());
    await renderOptions(root);
  });

  // Settings changed on a game page while this page is open: show them, and
  // build on them so the next save here doesn't undo them.
  stopWatchingSettings?.();
  stopWatchingSettings = watchSettings((next) => {
    settings = next;
    for (const [id, form] of gameForms) form.setValues(next.games[id]);
    hackgameForm.setValues(next.hackgame as unknown as SettingValues);
  });

  // History sections listen for storage changes; drop the old ones on re-render.
  activeHistory.forEach((section) => section.dispose());
  activeHistory = await Promise.all(
    [...GAMES, HACKGAME_HISTORY].map((game) =>
      renderHistorySection(game, showStatus)
    )
  );
  const historyFor = (id: string) =>
    activeHistory.find((h) => h.element.dataset.history === id)?.element ??
    null;

  const exportAll = el(
    "button",
    { type: "button", class: "secondary" },
    "Export everything (JSON)"
  );
  exportAll.addEventListener("click", async () => {
    try {
      download(
        `hfgs-backup-${new Date().toISOString().slice(0, 10)}.json`,
        "application/json",
        JSON.stringify(await exportEverything(), null, 2)
      );
    } catch (error) {
      showStatus(`Couldn't export: ${(error as Error)?.message}`, true);
    }
  });

  // Hidden unlocks: shown after clicking the version 7 times, or while one is on
  const experimental = experimentalSection(unlocks, async (next) => {
    try {
      await saveUnlocks(next);
      experimentalShown = true;
      await renderOptions(root);
      showStatus("Saved.");
    } catch (error) {
      showStatus(`Couldn't save: ${(error as Error)?.message}`, true);
    }
  });
  experimental.hidden = !(
    experimentalShown || Object.values(unlocks).some(Boolean)
  );

  // One tab per game: its settings, then its history
  const tabs = [
    ...GAMES.map((game, i) => ({
      id: game.id,
      name: game.name,
      content: [gameSections[i], historyFor(game.id)],
    })),
    {
      id: "hackgame",
      name: "Hack Game",
      content: [hackgameSection, historyFor("hackgame")],
    },
  ];

  root.replaceChildren(
    el("header", null, [
      el("span", { class: "logo", "aria-hidden": "true" }),
      el("h1", null, "HF Gaming Suite"),
      versionLabel(() => {
        experimentalShown = !experimentalShown;
        experimental.hidden = !experimentalShown;
      }),
    ]),
    gameTabs(tabs),
    experimental,
    el("div", { class: "actions page-actions" }, [reset, exportAll]),
    el(
      "p",
      { class: "description" },
      "Settings and history are kept in this browser only."
    ),
    status
  );
}

/** Clicks on the version number that reveal the Experimental card. */
export const REVEAL_CLICKS = 7;
/** The clicks must come within this long of each other. */
const REVEAL_GAP_MS = 1500;

/** Whether the Experimental card was revealed on this page (kept across re-renders). */
let experimentalShown = false;

/** The version number in the header; REVEAL_CLICKS quick clicks call `onReveal`. */
function versionLabel(onReveal: () => void): HTMLElement {
  const version = chrome.runtime.getManifest?.().version;
  const label = el("span", { class: "version" }, version ? `v${version}` : "");
  let clicks = 0;
  let last = 0;
  label.addEventListener("click", () => {
    const now = Date.now();
    clicks = now - last > REVEAL_GAP_MS ? 1 : clicks + 1;
    last = now;
    if (clicks < REVEAL_CLICKS) return;
    clicks = 0;
    onReveal();
  });
  return label;
}

/** The hidden Experimental card: one checkbox per unlock. */
function experimentalSection(
  unlocks: Unlocks,
  save: (next: Unlocks) => void
): HTMLElement {
  const rows = (Object.keys(UNLOCK_LABELS) as UnlockId[]).map((id) => {
    const { label, description } = UNLOCK_LABELS[id];
    const input = el("input", {
      type: "checkbox",
      id: `unlock-${id}`,
      checked: unlocks[id],
      "aria-describedby": `unlock-${id}-description`,
    });
    input.addEventListener("change", () =>
      save({ ...unlocks, [id]: input.checked })
    );
    return el("div", { class: "row checkbox" }, [
      input,
      el("div", null, [
        el("div", { class: "label-line" }, [
          el("label", { for: `unlock-${id}` }, label),
        ]),
        el(
          "p",
          { class: "description", id: `unlock-${id}-description` },
          description
        ),
      ]),
    ]);
  });
  return el("section", { class: "cards", "data-section": "experimental" }, [
    el("div", { class: "card" }, [
      el("h2", null, "Experimental"),
      el(
        "p",
        { class: "description intro" },
        "Open game pages pick these up from the next time you start the bot."
      ),
      ...rows,
    ]),
  ]);
}

let onHashChange: (() => void) | null = null;

interface Tab {
  id: string;
  name: string;
  content: (HTMLElement | null)[];
}

/**
 * Tabs, one per game. The open tab is kept in the address (#slots), so a
 * reload or a link opens the same one; arrow keys move between tabs.
 */
export function gameTabs(tabs: Tab[]): HTMLElement {
  const fromHash = () =>
    tabs.find((tab) => `#${tab.id}` === location.hash)?.id ?? tabs[0].id;
  const buttons = tabs.map((tab) =>
    el(
      "button",
      {
        type: "button",
        role: "tab",
        id: `tab-${tab.id}`,
        class: "tab",
        "aria-controls": `panel-${tab.id}`,
      },
      tab.name
    )
  );
  const panels = tabs.map((tab) =>
    el(
      "div",
      {
        role: "tabpanel",
        id: `panel-${tab.id}`,
        class: "tab-panel",
        "aria-labelledby": `tab-${tab.id}`,
      },
      tab.content
    )
  );
  const select = (id: string, focus = false) => {
    tabs.forEach((tab, i) => {
      const on = tab.id === id;
      buttons[i].setAttribute("aria-selected", String(on));
      buttons[i].tabIndex = on ? 0 : -1;
      panels[i].hidden = !on;
      if (on && focus) buttons[i].focus();
    });
    if (location.hash !== `#${id}`) history.replaceState(null, "", `#${id}`);
  };
  buttons.forEach((button, i) => {
    button.addEventListener("click", () => select(tabs[i].id));
    button.addEventListener("keydown", (event) => {
      const step =
        event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      select(tabs[(i + step + tabs.length) % tabs.length].id, true);
    });
  });
  select(fromHash());
  // A link or the back button changing the address switches tabs too
  if (onHashChange) window.removeEventListener("hashchange", onHashChange);
  onHashChange = () => select(fromHash());
  window.addEventListener("hashchange", onHashChange);
  return el("div", { class: "tabs" }, [
    el(
      "div",
      { class: "tab-list", role: "tablist", "aria-label": "Games" },
      buttons
    ),
    ...panels,
  ]);
}

let activeHistory: HistorySection[] = [];
let activeJobs: JobsView | null = null;
let stopWatchingSettings: (() => void) | null = null;

/** Settings plus every game's history, for a backup file. */
export async function exportEverything() {
  return {
    exportedAt: new Date().toISOString(),
    version: chrome.runtime.getManifest?.().version ?? null,
    settings: await loadSettings(),
    history: Object.fromEntries(
      await Promise.all(
        [...GAMES, HACKGAME_HISTORY].map(
          async (game) => [game.id, await loadHistory(game.id)] as const
        )
      )
    ),
  };
}
