// Service worker: toggles translation mode per tab and sends every translation, to the built-in engine (the offscreen
// document) or to the local llama-server.
import { type Settings, loadSettings } from "./settings.ts";
import {
  type HistoryPair,
  PLAMO_STOP,
  buildPfml3Prompt,
  matchGlossary,
} from "./text.ts";

interface ModelsResponse {
  data: { id: string }[];
}

interface CompletionsResponse {
  choices: { text: string; finish_reason: string }[];
}

export type TranslateRequest = {
  type: "translate";
  source: string;
  context: string;
  retry: boolean;
  // Serial mode: the previous translated paragraph.
  history?: HistoryPair;
};
// The options page lists the models of a URL through the service worker, which owns every fetch.
export type ModelsRequest = { type: "models"; url: string };
export type ModelsListResponse =
  | { ok: true; models: string[] }
  | { ok: false; message: string };
export type StatusMessage = { type: "status"; state: "on" | "off" | "error" };
// unreachable: llama-server cannot be reached. builtinFailed: the built-in engine could not load or run the model.
// noModel: the built-in engine's model is not downloaded; the options page was opened.
export type TranslateResponse =
  | { ok: true; text: string }
  | {
      ok: false;
      unreachable: boolean;
      builtinFailed: boolean;
      noModel: boolean;
      truncated: boolean;
      message: string;
    };
// The service worker asks the offscreen document (wllama) to complete a PFML3 prompt.
export type BuiltinRequest = {
  type: "builtin";
  prompt: string;
  temperature: number;
  device: Settings["device"];
};
// The offscreen document has had no completion for 5 minutes: the service worker may close it.
export type OffscreenIdleMessage = { type: "offscreenIdle" };
export type BuiltinResponse =
  | { ok: true; text: string; finishReason: string | null }
  | { ok: false; noModel: boolean; message: string };

// The output hit max_tokens, so the translation is cut off.
class TruncatedError extends Error {}

// Returns the model ids reported by llama-server's /v1/models.
async function listModels(baseUrl: string): Promise<string[]> {
  const res = await fetch(`${baseUrl}/v1/models`);
  if (!res.ok) throw new Error(`/v1/models failed: HTTP ${res.status}`);
  const body: ModelsResponse = await res.json();
  return body.data.map((m) => m.id);
}

// Sends a raw prompt to /v1/completions and returns choices[0].text trimmed.
async function complete(
  baseUrl: string,
  model: string,
  prompt: string,
  temperature = 0,
): Promise<string> {
  const res = await fetch(`${baseUrl}/v1/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      model,
      max_tokens: 600,
      temperature,
      stop: PLAMO_STOP,
    }),
  });
  if (!res.ok) throw new Error(`/v1/completions failed: HTTP ${res.status}`);
  const body: CompletionsResponse = await res.json();
  if (body.choices[0].finish_reason === "length")
    throw new TruncatedError("output reached max_tokens");
  return body.choices[0].text.trim();
}

// When no model is chosen, the first model of /v1/models is used, looked up once per URL per service worker lifetime.
const firstModels = new Map<string, Promise<string>>();

function firstModel(baseUrl: string): Promise<string> {
  let model = firstModels.get(baseUrl);
  if (!model) {
    model = listModels(baseUrl).then((ids) => {
      if (ids.length === 0) throw new Error("/v1/models returned no models");
      return ids[0];
    });
    model.catch(() => firstModels.delete(baseUrl));
    firstModels.set(baseUrl, model);
  }
  return model;
}

const failure = (
  message: string,
  kind: Partial<
    Record<"unreachable" | "builtinFailed" | "noModel" | "truncated", boolean>
  >,
): TranslateResponse => ({
  ok: false,
  unreachable: false,
  builtinFailed: false,
  noModel: false,
  truncated: false,
  ...kind,
  message,
});

// Opened on a built-in request; concurrent requests wait for the same check and creation. A request made while the
// document is being closed waits for the close and opens it again.
let openingOffscreen: Promise<void> | undefined;
let closingOffscreen: Promise<void> | undefined;
// Built-in requests from their start to their response: the offscreen document is not closed while any runs.
let builtinRunning = 0;

function openOffscreen(): Promise<void> {
  openingOffscreen ??= (async () => {
    await closingOffscreen;
    if (await chrome.offscreen.hasDocument()) return;
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["WORKERS"],
      justification: "Runs the built-in translation model (wllama) in workers.",
    });
  })().finally(() => {
    openingOffscreen = undefined;
  });
  return openingOffscreen;
}

// The offscreen document reports 5 minutes without a completion. While a built-in request runs here the report is
// ignored: the document reports again 5 minutes after its last completion.
function closeIdleOffscreen(): void {
  if (builtinRunning > 0 || closingOffscreen) return;
  closingOffscreen = chrome.offscreen
    .closeDocument()
    .catch(() => {}) // already closed
    .finally(() => {
      closingOffscreen = undefined;
    });
}

// Parallel requests all report the missing model at once; the options page is opened once for them.
let openingOptions: Promise<void> | undefined;

async function completeBuiltin(
  prompt: string,
  temperature: number,
  device: Settings["device"],
): Promise<TranslateResponse> {
  builtinRunning++;
  try {
    await openOffscreen();
    const req: BuiltinRequest = {
      type: "builtin",
      prompt,
      temperature,
      device,
    };
    const res: BuiltinResponse = await chrome.runtime.sendMessage(req);
    if (res.ok)
      return res.finishReason === "length"
        ? failure("output reached max_tokens", { truncated: true })
        : { ok: true, text: res.text.trim() };
    if (res.noModel) {
      openingOptions ??= chrome.runtime.openOptionsPage().finally(() => {
        openingOptions = undefined;
      });
      await openingOptions;
      return failure(res.message, { noModel: true });
    }
    return failure(res.message, { builtinFailed: true });
  } catch (e) {
    return failure(e instanceof Error ? e.message : String(e), {
      builtinFailed: true,
    });
  } finally {
    builtinRunning--;
  }
}

async function translate(req: TranslateRequest): Promise<TranslateResponse> {
  const settings = await loadSettings();
  const prompt = buildPfml3Prompt(req.source, req.context, {
    history: req.history ? [req.history] : [],
    glossary: matchGlossary(req.source, settings.glossary),
  });
  // A retry at temperature 0 would return the same text, so the retry samples a little.
  const temperature = req.retry ? 0.3 : 0;
  if (settings.engine === "builtin")
    return completeBuiltin(prompt, temperature, settings.device);
  try {
    const model = settings.model || (await firstModel(settings.url));
    const text = await complete(settings.url, model, prompt, temperature);
    return { ok: true, text };
  } catch (e) {
    // fetch rejects with TypeError when the server cannot be reached at all.
    return failure(
      `${settings.url}: ${e instanceof Error ? e.message : String(e)}`,
      {
        unreachable: e instanceof TypeError,
        truncated: e instanceof TruncatedError,
      },
    );
  }
}

async function models(req: ModelsRequest): Promise<ModelsListResponse> {
  try {
    return { ok: true, models: await listModels(req.url) };
  } catch (e) {
    return {
      ok: false,
      message: `${req.url}: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

// Injecting content.js toggles translation mode in that tab; the content script keeps the on/off state.
async function toggleTab(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"],
  });
}

// The reader's context menu item and shortcut: the command is set in the content script's world first, so this
// injection opens or closes the reader instead of toggling translation mode.
async function toggleReaderTab(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      globalThis.browserTranslatorCommand = "reader";
    },
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"],
  });
}

const READER_MENU_ID = "reader";
const READER_COMMAND = "toggle-reader";

const BADGE: Record<StatusMessage["state"], { text: string; color: string }> = {
  on: { text: "ON", color: "#1a73e8" },
  off: { text: "", color: "#1a73e8" },
  error: { text: "ERR", color: "#d93025" },
};

// Per-tab badges: Chrome clears them when the tab loads a new document (reload, normal navigation), which also
// ends translation mode; an SPA URL change keeps the document, the mode and the badge.
async function setBadge(
  tabId: number,
  state: StatusMessage["state"],
): Promise<void> {
  await chrome.action.setBadgeBackgroundColor({
    tabId,
    color: BADGE[state].color,
  });
  await chrome.action.setBadgeText({ tabId, text: BADGE[state].text });
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) toggleTab(tab.id).catch(console.error);
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: READER_MENU_ID,
    title: "リーダー表示",
    contexts: ["action", "page"],
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === READER_MENU_ID && tab?.id !== undefined)
    toggleReaderTab(tab.id).catch(console.error);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === READER_COMMAND && tab?.id !== undefined)
    toggleReaderTab(tab.id).catch(console.error);
});

chrome.runtime.onMessage.addListener(
  (
    msg:
      | TranslateRequest
      | ModelsRequest
      | StatusMessage
      | OffscreenIdleMessage,
    sender,
    sendResponse,
  ) => {
    if (msg.type === "offscreenIdle") {
      closeIdleOffscreen();
      return false;
    }
    if (msg.type === "status") {
      if (sender.tab?.id !== undefined)
        setBadge(sender.tab.id, msg.state).catch(console.error);
      return false;
    }
    if (msg.type === "models") {
      models(msg).then(sendResponse, console.error);
      return true;
    }
    translate(msg).then(sendResponse, console.error);
    return true; // keeps sendResponse alive for the async reply
  },
);

// The iife bundle keeps these functions local; expose them so verification can call them over CDP.
Object.assign(globalThis, {
  listModels,
  complete,
  buildPfml3Prompt,
  toggleReaderTab,
});
