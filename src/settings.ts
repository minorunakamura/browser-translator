// Extension settings, stored in chrome.storage.local and read by the service worker, content script and options page.
import type { GlossaryEntry } from "./text.ts";

// The built-in engine's only model, pinned to a commit; the options page downloads it and the offscreen document loads it.
export const BUILTIN_MODEL_URL =
  "https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF/resolve/7de4409f84a9d70e3a5e87b81e84883d49f77b58/plamo-3-translate-0.8b-Q4_K_M.gguf";

export interface Settings {
  // builtin: wllama in the offscreen document. llama: the llama-server at url.
  engine: "builtin" | "llama";
  // The built-in engine's device. webgpu: wllama's default, which falls back to the CPU when WebGPU is unavailable.
  device: "cpu" | "webgpu";
  // llama-server base URL without a trailing "/".
  url: string;
  // "" means the first model of /v1/models.
  model: string;
  mode: "parallel" | "serial";
  // replace: the translation takes the paragraph's place. bilingual: it is added below the original.
  display: "replace" | "bilingual";
  // The original-text bubble over a replaced paragraph, in the page and in the reader.
  bubble: boolean;
  glossary: GlossaryEntry[];
}

const DEFAULT_SETTINGS: Settings = {
  engine: "builtin",
  device: "cpu",
  url: "http://127.0.0.1:8080",
  model: "",
  mode: "parallel",
  display: "replace",
  bubble: true,
  glossary: [],
};

// Keys that were never saved come back with their default value.
export function loadSettings(): Promise<Settings> {
  return chrome.storage.local.get<Settings>(DEFAULT_SETTINGS);
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set(settings);
}
