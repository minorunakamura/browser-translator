// Offscreen document: runs the built-in engine (wllama, CPU) and completes the prompts the service worker sends.
import { Wllama } from "@wllama/wllama";
import type { BuiltinRequest, BuiltinResponse } from "./background.ts";
import { BUILTIN_MODEL_URL } from "./settings.ts";
import { PLAMO_STOP } from "./text.ts";

class NoModelError extends Error {}

// Loaded by the first request; concurrent requests wait for the same load. A failed load is tried again next time.
let loading: Promise<Wllama> | undefined;

async function load(): Promise<Wllama> {
  const wllama = new Wllama({ default: chrome.runtime.getURL("wllama.wasm") });
  // Only a complete download counts: getModels() leaves out invalid (interrupted) models.
  const model = (await wllama.modelManager.getModels()).find(
    (m) => m.url === BUILTIN_MODEL_URL,
  );
  if (!model) throw new NoModelError("the model is not downloaded");
  try {
    await wllama.loadModel(model, { n_ctx: 4096, n_gpu_layers: 0 });
  } catch (e) {
    await wllama.exit().catch(() => {});
    throw e;
  }
  return wllama;
}

async function complete(req: BuiltinRequest): Promise<BuiltinResponse> {
  let used: Promise<Wllama> | undefined;
  try {
    if (!loading) {
      loading = load();
      loading.catch(() => {
        loading = undefined;
      });
    }
    used = loading;
    const wllama = await used;
    const res = await wllama.createCompletion({
      prompt: req.prompt,
      max_tokens: 600,
      temperature: req.temperature,
      stop: PLAMO_STOP,
    });
    const choice = res.choices[0];
    return { ok: true, text: choice.text, finishReason: choice.finish_reason };
  } catch (e) {
    // A failed completion may leave wllama broken: the next request loads the model again.
    if (!(e instanceof NoModelError) && used) {
      if (loading === used) loading = undefined;
      used.then((w) => w.exit()).catch(() => {});
    }
    return {
      ok: false,
      noModel: e instanceof NoModelError,
      message: e instanceof Error ? e.message : String(e),
    };
  }
}

// Content scripts' and the options page's messages reach this document too; only the service worker's are answered.
chrome.runtime.onMessage.addListener(
  (
    msg: BuiltinRequest | { type: "translate" | "models" | "status" },
    _sender,
    sendResponse,
  ) => {
    if (msg.type !== "builtin") return false;
    complete(msg).then(sendResponse, console.error);
    return true; // keeps sendResponse alive for the async reply
  },
);
