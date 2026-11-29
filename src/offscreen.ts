// Offscreen document: runs the built-in engine (wllama, on the CPU or WebGPU) and completes the prompts the service worker sends.
import { Wllama } from "@wllama/wllama";
import type {
  BuiltinRequest,
  BuiltinResponse,
  OffscreenIdleMessage,
} from "./background.ts";
import { BUILTIN_MODEL_URL, type Settings } from "./settings.ts";
import { PLAMO_STOP } from "./text.ts";

class NoModelError extends Error {}

// The model loaded for one device. A request for another device loads it again; the old instance is exited once
// the completions running on it have finished.
interface Engine {
  device: Settings["device"];
  wllama: Promise<Wllama>;
  running: number;
  retired: boolean;
}

// Loaded by the first request; concurrent requests for the same device wait for the same load. A failed load is
// tried again next time.
let current: Engine | undefined;

async function load(device: Settings["device"]): Promise<Wllama> {
  const wllama = new Wllama({ default: chrome.runtime.getURL("wllama.wasm") });
  // Only a complete download counts: getModels() leaves out invalid (interrupted) models.
  const model = (await wllama.modelManager.getModels()).find(
    (m) => m.url === BUILTIN_MODEL_URL,
  );
  if (!model) throw new NoModelError("the model is not downloaded");
  try {
    // Without n_gpu_layers wllama uses WebGPU when the browser has it, and the CPU otherwise.
    await wllama.loadModel(model, {
      n_ctx: 4096,
      ...(device === "cpu" ? { n_gpu_layers: 0 } : {}),
    });
  } catch (e) {
    await wllama.exit().catch(() => {});
    throw e;
  }
  return wllama;
}

function exitEngine(engine: Engine): void {
  engine.wllama.then((w) => w.exit()).catch(() => {});
}

// Later requests load the model again; the instance is exited when nothing runs on it any more.
function retire(engine: Engine): void {
  if (engine.retired) return;
  engine.retired = true;
  if (current === engine) current = undefined;
  if (engine.running === 0) exitEngine(engine);
}

function engineFor(device: Settings["device"]): Engine {
  if (current?.device === device) return current;
  if (current) retire(current);
  const engine: Engine = {
    device,
    wllama: load(device),
    running: 0,
    retired: false,
  };
  engine.wllama.catch(() => {
    if (current === engine) current = undefined;
  });
  current = engine;
  return engine;
}

// The service worker stops after about 30 seconds idle, so this document keeps the clock: 5 minutes after the last
// completion (or after opening) with none running, it tells the service worker, which closes it to free the memory.
// The report repeats every 5 minutes while the document stays open (the service worker ignores it while a request
// runs).
const IDLE_CLOSE_MS = 5 * 60 * 1000;
let completing = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function armIdleTimer(): void {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const msg: OffscreenIdleMessage = { type: "offscreenIdle" };
    chrome.runtime.sendMessage(msg).catch(console.error);
    armIdleTimer();
  }, IDLE_CLOSE_MS);
}

async function complete(req: BuiltinRequest): Promise<BuiltinResponse> {
  completing++;
  clearTimeout(idleTimer);
  try {
    return await completeOn(engineFor(req.device), req);
  } finally {
    completing--;
    if (completing === 0) armIdleTimer();
  }
}

async function completeOn(
  engine: Engine,
  req: BuiltinRequest,
): Promise<BuiltinResponse> {
  engine.running++;
  try {
    const wllama = await engine.wllama;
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
    if (!(e instanceof NoModelError)) retire(engine);
    return {
      ok: false,
      noModel: e instanceof NoModelError,
      message: e instanceof Error ? e.message : String(e),
    };
  } finally {
    engine.running--;
    if (engine.retired && engine.running === 0) exitEngine(engine);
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

armIdleTimer();
