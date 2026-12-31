// Verification helpers for the extension's own UI and traffic: the options page and the service worker's requests.
import { readFileSync, writeFileSync } from "node:fs";
import { type CdpPipe, evaluate, sleep } from "./cdp.ts";

// What the options page form is filled with; glossary is the textarea text ("source = target" per line).
// With url the local LLM engine is chosen and its URL and models are filled; without url the built-in engine is
// chosen and the llama-server rows are skipped.
export interface OptionsInput {
  url?: string;
  // Path of a screenshot of the page after saving.
  screenshot: string;
  model?: string;
  mode?: "parallel" | "serial";
  display?: "replace" | "bilingual";
  // The checkbox of the original-text bubble; clicked only when it is not in this state yet.
  bubble?: boolean;
  // The built-in engine's 「計算に使う装置」.
  device?: "cpu" | "webgpu";
  glossary?: string;
}

export interface OptionsResult {
  modelsStatus: string;
  modelOptions: { value: string; text: string }[];
  saveStatus: string;
  // The bubble checkbox as the page opened, before the form was filled.
  bubbleAtOpen: boolean;
  stored: Record<string, unknown>;
}

// The models status after the list was fetched (or failed).
const settled = (t: string) => t !== "" && t !== "取得中…";

// Opens chrome-extension://<id>/options.html in a new tab, fills the form like a user (engine, URL, reload models,
// select, radios, textarea), presses 保存 and returns what the page showed and what was stored.
export async function applyOptions(
  cdp: CdpPipe,
  extensionId: string,
  worker: string,
  input: OptionsInput,
): Promise<OptionsResult> {
  const { targetId }: { targetId: string } = await cdp.send(
    "Target.createTarget",
    { url: `chrome-extension://${extensionId}/options.html` },
  );
  const { sessionId: page }: { sessionId: string } = await cdp.send(
    "Target.attachToTarget",
    { targetId, flatten: true },
  );
  const text = (id: string) =>
    evaluate(
      cdp,
      page,
      `document.getElementById(${JSON.stringify(id)})?.textContent ?? ""`,
    );
  const waitText = async (id: string, done: (t: string) => boolean) => {
    for (let i = 0; i < 40; i++) {
      const t: string = await text(id);
      if (done(t)) return t;
      await sleep(250);
    }
    throw new Error(`#${id} did not settle: ${await text(id)}`);
  };
  // The page loads the saved settings (the model state of the built-in engine is shown last).
  await waitText("model-state", (t) => t !== "");
  const bubbleAtOpen: boolean = await evaluate(
    cdp,
    page,
    `document.querySelector('input[name="bubble"]').checked`,
  );
  const engine = input.url === undefined ? "builtin" : "llama";
  await evaluate(
    cdp,
    page,
    `document.querySelector('input[name="engine"][value="${engine}"]').click()`,
  );
  let modelsStatus = "";
  let modelOptions: OptionsResult["modelOptions"] = [];
  if (input.url !== undefined) {
    // Choosing the local LLM lists the models of the saved URL first.
    await waitText("models-status", settled);
    await evaluate(
      cdp,
      page,
      `(() => {
        document.getElementById("url").value = ${JSON.stringify(input.url)};
        document.getElementById("models-status").textContent = "";
        document.getElementById("reload-models").click();
      })()`,
    );
    modelsStatus = await waitText("models-status", settled);
    modelOptions = await evaluate(
      cdp,
      page,
      `[...document.getElementById("model").options].map((o) => ({ value: o.value, text: o.textContent }))`,
    );
  }
  await evaluate(
    cdp,
    page,
    `(() => {
      const input = ${JSON.stringify({ ...input, screenshot: undefined })};
      if (input.model !== undefined) document.getElementById("model").value = input.model;
      if (input.mode !== undefined)
        document.querySelector('input[name="mode"][value="' + input.mode + '"]').click();
      if (input.display !== undefined)
        document.querySelector('input[name="display"][value="' + input.display + '"]').click();
      const bubble = document.querySelector('input[name="bubble"]');
      if (input.bubble !== undefined && bubble.checked !== input.bubble) bubble.click();
      if (input.device !== undefined)
        document.querySelector('input[name="device"][value="' + input.device + '"]').click();
      if (input.glossary !== undefined) document.getElementById("glossary").value = input.glossary;
      document.getElementById("save-status").textContent = "";
      document.querySelector('button[type="submit"]').click();
    })()`,
  );
  const saveStatus = await waitText("save-status", (t) => t !== "");
  const { data }: { data: string } = await cdp.send(
    "Page.captureScreenshot",
    { format: "png" },
    page,
  );
  writeFileSync(input.screenshot, Buffer.from(data, "base64"));
  const stored = await evaluate(cdp, worker, "chrome.storage.local.get(null)");
  await cdp.send("Target.closeTarget", { targetId });
  return { modelsStatus, modelOptions, saveStatus, bubbleAtOpen, stored };
}

// The url given to the built-in engine's requests in the recorded list, so the helpers' "/v1/completions" filters
// count them like llama-server's.
export const BUILTIN_COMPLETIONS = "builtin:/v1/completions";

export interface WorkerRequest {
  url: string;
  started: number;
  // Wall clock (seconds since the epoch) when sent, for comparing with Date.now() in a page.
  wallTime?: number;
  finished?: number;
  failed?: string;
  body?: {
    model?: string;
    prompt?: string;
    temperature?: number;
    device?: string;
  };
  responseText?: string;
  finishReason?: string;
}

// Records the service worker's network requests (Network domain on the worker session) with their timing,
// JSON body and, for completions, choices[0].text and finish_reason of the response.
export async function recordWorkerRequests(
  cdp: CdpPipe,
  worker: string,
): Promise<WorkerRequest[]> {
  const requests: WorkerRequest[] = [];
  const byId = new Map<string, WorkerRequest>();
  cdp.onEvent((msg) => {
    if (msg.sessionId !== worker) return;
    const p = msg.params;
    if (msg.method === "Network.requestWillBeSent") {
      const r: WorkerRequest = {
        url: p.request.url,
        started: p.timestamp,
        wallTime: p.wallTime,
      };
      if (p.request.postData) r.body = JSON.parse(p.request.postData);
      byId.set(p.requestId, r);
      requests.push(r);
    } else if (msg.method === "Network.loadingFailed") {
      const r = byId.get(p.requestId);
      if (r) {
        r.finished = p.timestamp;
        r.failed = p.errorText;
      }
    } else if (msg.method === "Network.loadingFinished") {
      const r = byId.get(p.requestId);
      if (!r) return;
      cdp
        .send("Network.getResponseBody", { requestId: p.requestId }, worker)
        .then(({ body }: { body: string }) => {
          if (r.url.endsWith("/v1/completions")) {
            const choice = JSON.parse(body).choices?.[0];
            r.responseText = choice?.text?.trim();
            r.finishReason = choice?.finish_reason;
          }
        })
        .catch((e: unknown) => {
          r.failed = `response body: ${String(e)}`;
        })
        .finally(() => {
          r.finished = p.timestamp;
        });
    }
  });
  await cdp.send("Network.enable", {}, worker);
  return requests;
}

// Records the built-in engine's requests (the service worker's messages to the offscreen document) into requests,
// with the prompt, temperature, response text and finish_reason, like recordWorkerRequests does for llama-server.
// The service worker's chrome.runtime.sendMessage is wrapped over CDP (a Runtime binding reports each message);
// the extension itself is not changed.
export async function recordBuiltinRequests(
  cdp: CdpPipe,
  worker: string,
  requests: WorkerRequest[],
): Promise<void> {
  const byId = new Map<string, WorkerRequest>();
  cdp.onEvent((msg) => {
    if (
      msg.sessionId !== worker ||
      msg.method !== "Runtime.bindingCalled" ||
      msg.params.name !== "__btBuiltin"
    )
      return;
    const e = JSON.parse(msg.params.payload);
    if (e.phase === "sent") {
      const r: WorkerRequest = {
        url: BUILTIN_COMPLETIONS,
        started: e.started,
        wallTime: e.wallTime,
        body: {
          model: "builtin",
          prompt: e.prompt,
          temperature: e.temperature,
          device: e.device,
        },
      };
      byId.set(e.id, r);
      requests.push(r);
      return;
    }
    const r = byId.get(e.id);
    if (!r) return;
    r.finished = e.finished;
    if (e.res?.ok) {
      r.responseText = e.res.text.trim();
      r.finishReason = e.res.finishReason;
    } else r.failed = e.res?.message ?? e.error;
  });
  // The worker may still be starting right after the extension loads.
  for (let i = 0; i < 40; i++) {
    if ((await evaluate(cdp, worker, "typeof chrome?.runtime")) === "object")
      break;
    await sleep(250);
  }
  await cdp.send("Runtime.addBinding", { name: "__btBuiltin" }, worker);
  await evaluate(
    cdp,
    worker,
    `(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      const report = (e) => globalThis.__btBuiltin(JSON.stringify(e));
      chrome.runtime.sendMessage = (msg, ...rest) => {
        if (msg?.type !== "builtin") return send(msg, ...rest);
        const id = crypto.randomUUID();
        report({ id, phase: "sent", started: performance.now() / 1000, wallTime: Date.now() / 1000,
          prompt: msg.prompt, temperature: msg.temperature, device: msg.device });
        return send(msg, ...rest).then(
          (res) => (report({ id, phase: "done", finished: performance.now() / 1000, res }), res),
          (err) => {
            report({ id, phase: "done", finished: performance.now() / 1000, error: String(err) });
            throw err;
          },
        );
      };
    })()`,
  );
}

export interface ConsoleEntry {
  // Wall clock in ms.
  time: number;
  type: string;
  text: string;
}

// Records the console of every offscreen document of the extension into entries (wllama's load log is there, e.g.
// "load_tensors: ... WebGPU model buffer size"). Needs Target.setDiscoverTargets (loadExtensionAndAttachWorker sets
// it). The document opens with the first translation; Runtime.enable after the attach also reports the messages
// logged before it, so the start of the load is not missed.
export function recordOffscreenConsole(
  cdp: CdpPipe,
  extensionId: string,
  entries: ConsoleEntry[],
): void {
  const sessions = new Set<string>();
  const attachedTargets = new Set<string>();
  const offscreenUrl = `chrome-extension://${extensionId}/offscreen.html`;
  cdp.onEvent((msg) => {
    // The document's Target.targetCreated comes with an empty url; its url arrives with Target.targetInfoChanged.
    if (
      (msg.method === "Target.targetCreated" ||
        msg.method === "Target.targetInfoChanged") &&
      msg.params.targetInfo.url === offscreenUrl
    ) {
      const { targetId } = msg.params.targetInfo;
      if (attachedTargets.has(targetId)) return;
      attachedTargets.add(targetId);
      cdp
        .send("Target.attachToTarget", {
          targetId,
          flatten: true,
        })
        .then(({ sessionId }: { sessionId: string }) => {
          sessions.add(sessionId);
          return cdp.send("Runtime.enable", {}, sessionId);
        })
        .catch((e: unknown) => {
          entries.push({ time: Date.now(), type: "attach", text: String(e) });
        });
      return;
    }
    if (
      msg.method === "Runtime.consoleAPICalled" &&
      msg.sessionId !== undefined &&
      sessions.has(msg.sessionId)
    )
      entries.push({
        time: msg.params.timestamp,
        type: msg.params.type,
        text: msg.params.args
          .map((a: { value?: unknown; description?: string }) =>
            typeof a.value === "string"
              ? a.value
              : a.value !== undefined
                ? JSON.stringify(a.value)
                : (a.description ?? ""),
          )
          .join(" "),
      });
  });
}

// One model load each: the backends of llama.cpp's "load_tensors: <backend> model buffer size" lines after its
// "load_tensors: loading model tensors" line, e.g. ["WebGPU", ...] with WebGPU and no "WebGPU" on the CPU.
export function modelLoads(entries: ConsoleEntry[]): string[][] {
  const loads: string[][] = [];
  for (const e of entries) {
    if (/load_tensors: loading model tensors/.test(e.text)) loads.push([]);
    const m = /load_tensors:\s+(\S+) model buffer size/.exec(e.text);
    if (m) loads.at(-1)?.push(m[1]);
  }
  return loads;
}

// Requests the extension (its service worker, offscreen document, pages and their workers) sent, from Chrome's net
// log (--log-net-log=<file>, complete after Chrome closed): url and wall-clock time in ms. Requests of web pages and
// of Chrome itself have another initiator and are left out.
// A Chrome that was stopped before it finished the file leaves the events array open; the complete events up to
// there are read and truncated is true (requests at the very end may be missing).
export function extensionNetLog(
  file: string,
  extensionId: string,
): { requests: { url: string; time: number }[]; truncated: boolean } {
  const text = readFileSync(file, "utf8");
  let log;
  let truncated = false;
  try {
    log = JSON.parse(text);
  } catch {
    truncated = true;
    // Chrome writes one event per line, each ending with "},".
    log = JSON.parse(`${text.slice(0, text.lastIndexOf("},\n") + 1)}]}`);
  }
  const type = log.constants.logEventTypes.URL_REQUEST_START_JOB;
  const offset = Number(log.constants.timeTickOffset);
  const origin = `chrome-extension://${extensionId}`;
  const requests = log.events
    .filter(
      (e: { type: number; params?: { url?: string; initiator?: string } }) =>
        e.type === type &&
        e.params?.url !== undefined &&
        e.params.initiator === origin &&
        !e.params.url.startsWith(`${origin}/`),
    )
    .map((e: { time: string; params: { url: string } }) => ({
      url: e.params.url,
      time: Number(e.time) + offset,
    }));
  return { requests, truncated };
}

// Largest number of requests in flight at the same time.
export function maxInFlight(requests: WorkerRequest[]): number {
  const edges = requests.flatMap((r) => [
    { t: r.started, d: 1 },
    { t: r.finished ?? Number.POSITIVE_INFINITY, d: -1 },
  ]);
  edges.sort((a, b) => a.t - b.t || a.d - b.d);
  let now = 0;
  let max = 0;
  for (const e of edges) {
    now += e.d;
    max = Math.max(max, now);
  }
  return max;
}

const T = "<|plamo:tag|>";

export interface Pfml3Element {
  name: string;
  attrs: string;
  body: string;
  terms: { source: string; target: string }[];
}

// Splits a PFML3 prompt into its elements, e.g. { name: "input", attrs: "lang=en", body: "..." };
// glossary items are in terms.
export function pfml3Elements(prompt: string): Pfml3Element[] {
  return prompt
    .split(T)
    .slice(1)
    .map((part) => {
      const [head, ...rest] = part.split("<|plamo:msg|>");
      const [nameAndKeys, ...items] = head.split("<|plamo:index|>");
      const [name, ...kv] = nameAndKeys.split("<|plamo:key|>");
      return {
        name,
        attrs: kv.map((x) => x.replace("<|plamo:val|>", "=")).join(","),
        body: rest.join("<|plamo:msg|>"),
        terms: items.map((item) => {
          const [source, target] = item.split("<|plamo:item|>");
          return { source, target };
        }),
      };
    });
}
