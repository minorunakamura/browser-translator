// Options page: edits the settings in chrome.storage.local and downloads the built-in engine's model.
// llama-server's models are listed through the service worker.
import { ModelManager } from "@wllama/wllama";
import type { ModelsListResponse, ModelsRequest } from "./background.ts";
import {
  BUILTIN_MODEL_URL,
  type Settings,
  loadSettings,
  saveSettings,
} from "./settings.ts";
import type { GlossaryEntry } from "./text.ts";

function byId<T extends HTMLElement>(
  id: string,
  type: { new (): T; prototype: T },
): T {
  const el = document.getElementById(id);
  if (!(el instanceof type)) throw new Error(`#${id} not found`);
  return el;
}

const form = byId("settings", HTMLFormElement);
const urlInput = byId("url", HTMLInputElement);
const modelSelect = byId("model", HTMLSelectElement);
const modelsStatus = byId("models-status", HTMLSpanElement);
const bubbleInput = byId("bubble", HTMLInputElement);
const glossaryInput = byId("glossary", HTMLTextAreaElement);
const saveStatus = byId("save-status", HTMLSpanElement);
const modelState = byId("model-state", HTMLSpanElement);
const downloadButton = byId("download-model", HTMLButtonElement);
const downloadError = byId("download-error", HTMLSpanElement);
// The same OPFS cache the offscreen document loads the model from.
const modelManager = new ModelManager();

const mb = (bytes: number) => Math.round(bytes / 1e6);

async function showModelState(): Promise<void> {
  const model = (await modelManager.getModels()).find(
    (m) => m.url === BUILTIN_MODEL_URL,
  );
  downloadButton.disabled = !!model;
  modelState.textContent = model
    ? `取得済み（${mb(model.size)}MB）`
    : "未取得。内蔵エンジンで訳すには「モデルを取得」を押してください（約 573MB、外部の huggingface.co から取得）";
}

downloadButton.addEventListener("click", () => {
  downloadButton.disabled = true;
  downloadError.textContent = "";
  modelState.textContent = "取得中… 0%";
  // Closing the page stops the download; pressing the button again resumes it (wllama keeps the partial file).
  modelManager
    .downloadModel(BUILTIN_MODEL_URL, {
      progressCallback: ({ loaded, total }) => {
        modelState.textContent = `取得中… ${total ? Math.floor((loaded / total) * 100) : 0}%（${mb(loaded)} / ${mb(total)}MB）`;
      },
    })
    .then(showModelState)
    .catch((e: unknown) => {
      downloadError.textContent = `取得できません（${e instanceof Error ? e.message : String(e)}）`;
      return showModelState();
    })
    .catch(console.error);
});

// The URL loaded from storage.
let savedUrl = "";

const selectedEngine = (): Settings["engine"] =>
  new FormData(form).get("engine") === "llama" ? "llama" : "builtin";

// Shows only the rows of the chosen engine; the hidden URL is disabled so it is not validated (type="url" too).
function showEngine(engine: Settings["engine"]): void {
  for (const row of form.querySelectorAll<HTMLElement>("[data-engine]"))
    row.hidden = row.dataset.engine !== engine;
  urlInput.disabled = engine !== "llama";
}

// One "source = target" per line, split at the first "="; blank lines and lines with an empty side are ignored.
function parseGlossary(text: string): GlossaryEntry[] {
  return text.split("\n").flatMap((line) => {
    const i = line.indexOf("=");
    if (i === -1) return [];
    const source = line.slice(0, i).trim();
    const target = line.slice(i + 1).trim();
    return source && target ? [{ source, target }] : [];
  });
}

const formatGlossary = (glossary: GlossaryEntry[]) =>
  glossary.map((g) => `${g.source} = ${g.target}`).join("\n");

// Parses the URL and drops the trailing "/"; undefined when it cannot be parsed.
function normalizeUrl(text: string): string | undefined {
  const url = text.trim();
  if (!URL.canParse(url)) return undefined;
  return url.replace(/\/+$/, "");
}

function setModelOptions(models: string[], selected: string): void {
  const first = new Option("先頭のモデルを使う", "");
  const options = models.map((id) => new Option(id, id));
  // Keep a saved model visible even when the server does not list it now.
  if (selected && !models.includes(selected))
    options.push(new Option(`${selected}（一覧にない）`, selected));
  modelSelect.replaceChildren(first, ...options);
  modelSelect.value = selected;
}

async function reloadModels(selected: string): Promise<void> {
  const url = normalizeUrl(urlInput.value);
  if (!url) {
    modelsStatus.textContent = "URL を解析できません";
    setModelOptions([], selected);
    return;
  }
  modelsStatus.textContent = "取得中…";
  const req: ModelsRequest = { type: "models", url };
  const res: ModelsListResponse = await chrome.runtime.sendMessage(req);
  if (res.ok) {
    modelsStatus.textContent = `${res.models.length} 個のモデル`;
    setModelOptions(res.models, selected);
  } else {
    modelsStatus.textContent = `モデルの一覧を取得できません（${res.message}）`;
    setModelOptions([], selected);
  }
}

async function init(): Promise<void> {
  const settings = await loadSettings();
  for (const radio of form.querySelectorAll<HTMLInputElement>(
    'input[name="engine"]',
  ))
    radio.checked = radio.value === settings.engine;
  showEngine(settings.engine);
  for (const radio of form.querySelectorAll<HTMLInputElement>(
    'input[name="device"]',
  ))
    radio.checked = radio.value === settings.device;
  savedUrl = settings.url;
  urlInput.value = settings.url;
  for (const radio of form.querySelectorAll<HTMLInputElement>(
    'input[name="mode"]',
  ))
    radio.checked = radio.value === settings.mode;
  for (const radio of form.querySelectorAll<HTMLInputElement>(
    'input[name="display"]',
  ))
    radio.checked = radio.value === settings.display;
  bubbleInput.checked = settings.bubble;
  glossaryInput.value = formatGlossary(settings.glossary);
  // The hidden select keeps the saved model, so saving with the built-in engine does not drop it.
  setModelOptions([], settings.model);
  // llama-server is only contacted when the local LLM is chosen.
  if (settings.engine === "llama") await reloadModels(settings.model);
  await showModelState();
}

for (const radio of form.querySelectorAll<HTMLInputElement>(
  'input[name="engine"]',
))
  radio.addEventListener("change", () => {
    showEngine(selectedEngine());
    if (selectedEngine() === "llama")
      reloadModels(modelSelect.value).catch(console.error);
  });

byId("reload-models", HTMLButtonElement).addEventListener("click", () => {
  reloadModels(modelSelect.value).catch(console.error);
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const engine = selectedEngine();
  // With the built-in engine the hidden URL is not validated; one that does not parse keeps the saved URL.
  const url =
    normalizeUrl(urlInput.value) ??
    (engine === "builtin" ? savedUrl : undefined);
  if (url === undefined) {
    saveStatus.textContent = "URL を解析できません。保存していません";
    return;
  }
  const data = new FormData(form);
  const mode = data.get("mode") === "serial" ? "serial" : "parallel";
  const display = data.get("display") === "bilingual" ? "bilingual" : "replace";
  const device = data.get("device") === "webgpu" ? "webgpu" : "cpu";
  const settings: Settings = {
    engine,
    device,
    url,
    model: modelSelect.value,
    mode,
    display,
    bubble: data.has("bubble"),
    glossary: parseGlossary(glossaryInput.value),
  };
  saveStatus.textContent = "";
  saveSettings(settings).then(
    () => {
      savedUrl = url;
      urlInput.value = url;
      glossaryInput.value = formatGlossary(settings.glossary);
      saveStatus.textContent = "保存しました";
    },
    (e: unknown) => {
      saveStatus.textContent = `保存できません（${String(e)}）`;
    },
  );
});

init().catch(console.error);
