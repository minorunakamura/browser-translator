// Built-in engine (wllama in the offscreen document), in one run with one kept profile (removed at the end):
//   1. A new profile (no model): the toolbar button opens the options page, translation mode stays off quietly.
//   2. The options page's 「モデルを取得」 downloads the model once (progress, 取得済み, only huggingface.co / *.hf.co).
//   3. Restarting Chrome with that profile, the existing helpers translate with --builtin: the reference page
//      (verify-translate.ts translate, bilingual), react.dev/learn (verify-react.ts replace) and the reader
//      (verify-reader-translate.ts replace).
//   4. Serial mode with the glossary, then parallel: the prompts the service worker sends to the offscreen document.
//   5. 「計算に使う装置」: verify-translate.ts translate with --device=cpu and --device=webgpu (each a new Chrome; the
//      offscreen document's console tells the devices apart), then in one Chrome CPU → WebGPU saved while the page
//      is being translated → CPU again: each change loads the model again on the next request.
//   6. Closing: the offscreen document stays while the page is being translated, closes about 5 minutes after the
//      last completion (the tab still in translation mode), and the next translation opens it again and translates.
// Every launch writes Chrome's net log; the extension's requests in it show what left the machine.
// Usage: node scripts/verify-builtin.ts <evidenceDir> [--only=device|--only=close]
//   --only=device / --only=close: after 1 and 2 (the model has to be downloaded into the new profile), only 5 / 6.
// Run `pnpm run build` first so dist/ is up to date. No llama-server is needed. The download takes about a minute.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type CdpPipe,
  evaluate,
  launchChrome,
  loadExtensionAndAttachWorker,
  sleep,
} from "./cdp.ts";
import {
  type ConsoleEntry,
  type WorkerRequest,
  applyOptions,
  extensionNetLog,
  maxInFlight,
  modelLoads,
  pfml3Elements,
  recordBuiltinRequests,
  recordOffscreenConsole,
  recordWorkerRequests,
} from "./extension.ts";

const REFERENCE_PAGE =
  "https://huggingface.co/blog/ibm-research/an-indic-voice-agent-with-cuga";
// Same glossary as scripts/verify-settings.ts.
const GLOSSARY = "pi = パイ\nharness = 実行基盤\n";

const argv = process.argv.slice(2);
const [evidenceDir] = argv.filter((a) => !a.startsWith("--"));
const only = argv.find((a) => a.startsWith("--only="))?.slice(7);
if (
  !evidenceDir ||
  (only !== undefined && only !== "device" && only !== "close")
) {
  console.error(
    "usage: node scripts/verify-builtin.ts <evidenceDir> [--only=device|--only=close]",
  );
  process.exit(2);
}
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const extensionPath = resolve(scriptsDir, "..", "dist");
mkdirSync(evidenceDir, { recursive: true });
// The profile (with the model in OPFS) and the net logs, which also hold the pages' URLs, stay out of the evidence.
const workDir = mkdtempSync(join(tmpdir(), "bt-chrome-builtin-"));
const profile = join(workDir, "profile");
const netLogOf = (name: string) => join(workDir, `netlog-${name}.json`);

const record: Record<string, unknown> = {
  extensionPath,
  startedAt: new Date().toISOString(),
};
const checks: Record<string, boolean> = {};
let extensionId = "";

const external = (url: string) =>
  !/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url);
const hostOf = (url: string) => new URL(url).host;
const isHf = (host: string) =>
  host === "huggingface.co" || host.endsWith(".hf.co");

async function screenshot(
  cdp: CdpPipe,
  session: string,
  name: string,
): Promise<void> {
  const { data }: { data: string } = await cdp.send(
    "Page.captureScreenshot",
    { format: "png" },
    session,
  );
  writeFileSync(join(evidenceDir, name), Buffer.from(data, "base64"));
}

async function openPage(cdp: CdpPipe, url: string) {
  const { targetId }: { targetId: string } = await cdp.send(
    "Target.createTarget",
    { url: "about:blank" },
  );
  const { sessionId }: { sessionId: string } = await cdp.send(
    "Target.attachToTarget",
    { targetId, flatten: true },
  );
  await cdp.send("Page.enable", {}, sessionId);
  const loaded = cdp.waitFor(
    "Page.loadEventFired",
    (_p, msg) => msg.sessionId === sessionId,
    60000,
  );
  await cdp.send("Page.navigate", { url }, sessionId);
  await loaded;
  await sleep(2000);
  await cdp.send("Target.activateTarget", { targetId });
  const { targetInfos }: { targetInfos: { targetId: string; url: string }[] } =
    await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] });
  const tab = targetInfos.find((t) => t.url === url)?.targetId;
  if (!tab) throw new Error(`tab target of ${url} not found`);
  return { targetId, sessionId, tab };
}

async function targets(cdp: CdpPipe) {
  const {
    targetInfos,
  }: { targetInfos: { targetId: string; type: string; url: string }[] } =
    await cdp.send("Target.getTargets");
  return targetInfos.filter((t) => t.url.includes(extensionId));
}

// Attaches to the offscreen document once it exists and records its Network requests (requests made before the
// attach are only in the net log).
async function attachOffscreen(
  cdp: CdpPipe,
  into: WorkerRequest[],
): Promise<boolean> {
  const t = (await targets(cdp)).find((x) => x.url.endsWith("/offscreen.html"));
  if (!t) return false;
  const { sessionId }: { sessionId: string } = await cdp.send(
    "Target.attachToTarget",
    { targetId: t.targetId, flatten: true },
  );
  into.push(...(await recordWorkerRequests(cdp, sessionId)));
  return true;
}

// --- 1 and 2: a new profile, no model; then the download.
async function phaseNoModelAndDownload(): Promise<void> {
  const chrome = launchChrome({
    extraArgs: ["--window-size=1280,1000", `--log-net-log=${netLogOf("1")}`],
    keptUserDataDir: profile,
  });
  const marks: Record<string, number> = {};
  try {
    const { cdp } = chrome;
    record.chrome = (await cdp.send("Browser.getVersion")).product;
    const loaded = await loadExtensionAndAttachWorker(cdp, extensionPath);
    extensionId = loaded.extensionId;
    const sw = loaded.sessionId;
    const workerRequests = await recordWorkerRequests(cdp, sw);
    const offscreenRequests: WorkerRequest[] = [];
    const stored = await evaluate(cdp, sw, "chrome.storage.local.get(null)");
    const page = await openPage(cdp, REFERENCE_PAGE);
    await screenshot(cdp, page.sessionId, "builtin-1-before.png");
    marks.click = Date.now();
    await cdp.send("Extensions.triggerAction", {
      id: extensionId,
      targetId: page.tab,
    });
    let optionsTargets: { type: string; url: string }[] = [];
    for (let i = 0; i < 40 && optionsTargets.length === 0; i++) {
      await sleep(250);
      optionsTargets = (await targets(cdp)).filter((t) =>
        t.url.includes("options"),
      );
    }
    await sleep(3000);
    const offscreenAttached = await attachOffscreen(cdp, offscreenRequests);
    const tabId: number = await evaluate(
      cdp,
      sw,
      `chrome.tabs.query({}).then((tabs) => tabs.find((t) => t.url === ${JSON.stringify(REFERENCE_PAGE)}).id)`,
    );
    const badge = await evaluate(
      cdp,
      sw,
      `chrome.action.getBadgeText({ tabId: ${tabId} })`,
    );
    const marks1: number = await evaluate(
      cdp,
      page.sessionId,
      "document.querySelectorAll('[data-browser-translator]').length",
    );
    await screenshot(cdp, page.sessionId, "builtin-1-page-after-click.png");
    const shownOptions = optionsTargets.find((t) => t.type === "page");
    if (shownOptions) {
      const t = (await targets(cdp)).find((x) => x.url === shownOptions.url);
      if (t) {
        const { sessionId } = await cdp.send("Target.attachToTarget", {
          targetId: t.targetId,
          flatten: true,
        });
        await sleep(500);
        await screenshot(cdp, sessionId, "builtin-1-options-opened.png");
      }
    }
    record.noModel = {
      defaultSettings: stored,
      optionsTargets,
      badge,
      pageMarkers: marks1,
      offscreenAttached,
      workerRequests: workerRequests.map((r) => r.url),
      offscreenRequests: offscreenRequests.map((r) => r.url),
    };
    checks.noModelDefaultEngine = stored.engine === undefined; // nothing saved: loadSettings gives "builtin"
    checks.noModelOpensOptions = optionsTargets.some((t) =>
      t.url.endsWith("/options.html"),
    );
    checks.noModelQuietlyOff = badge === "" && marks1 === 0;

    // 2. The download, from the options page in a tab of its own.
    const { targetId } = await cdp.send("Target.createTarget", {
      url: `chrome-extension://${extensionId}/options.html`,
    });
    const { sessionId: opts } = await cdp.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const state = (): Promise<{
      state: string;
      error: string;
      disabled: boolean;
      builtinRows: boolean;
      llamaRows: boolean;
    }> =>
      evaluate(
        cdp,
        opts,
        `({ state: document.getElementById("model-state")?.textContent ?? "",
           error: document.getElementById("download-error")?.textContent ?? "",
           disabled: document.getElementById("download-model")?.disabled ?? false,
           builtinRows: [...document.querySelectorAll('[data-engine="builtin"]')].every((r) => !r.hidden),
           llamaRows: [...document.querySelectorAll('[data-engine="llama"]')].some((r) => !r.hidden) })`,
      );
    let s = await state();
    for (let i = 0; i < 40 && s.state === ""; i++) {
      await sleep(250);
      s = await state();
    }
    const before = s;
    await screenshot(cdp, opts, "builtin-2-options-no-model.png");
    // Switching the radio (without saving) shows only the other engine's rows; choosing the local LLM lists the
    // models of the saved URL, as before.
    marks.radio = Date.now();
    await evaluate(
      cdp,
      opts,
      `document.querySelector('input[name="engine"][value="llama"]').click()`,
    );
    await sleep(500);
    const asLlama = await state();
    await screenshot(cdp, opts, "builtin-2-options-llama-radio.png");
    await evaluate(
      cdp,
      opts,
      `document.querySelector('input[name="engine"][value="builtin"]').click()`,
    );
    await sleep(300);
    // A URL the local LLM would reject, typed and then hidden by going back to the built-in engine, does not stop
    // saving and is not saved.
    const storedBeforeSave = await evaluate(
      cdp,
      sw,
      "chrome.storage.local.get(null)",
    );
    await evaluate(
      cdp,
      opts,
      `(() => {
        document.querySelector('input[name="engine"][value="llama"]').click();
        document.getElementById("url").value = "abc";
        document.querySelector('input[name="engine"][value="builtin"]').click();
        document.getElementById("save-status").textContent = "";
        document.querySelector('button[type="submit"]').click();
      })()`,
    );
    let saveStatus = "";
    for (let i = 0; i < 40 && saveStatus === ""; i++) {
      await sleep(250);
      saveStatus = await evaluate(
        cdp,
        opts,
        `document.getElementById("save-status").textContent`,
      );
    }
    const storedAfterSave = await evaluate(
      cdp,
      sw,
      "chrome.storage.local.get(null)",
    );
    await screenshot(cdp, opts, "builtin-2-options-saved-hidden-url.png");
    record.hiddenUrlSave = { saveStatus, storedBeforeSave, storedAfterSave };
    checks.optionsSaveIgnoresHiddenUrl =
      saveStatus === "保存しました" &&
      storedAfterSave.engine === "builtin" &&
      storedAfterSave.url === (storedBeforeSave.url ?? "http://127.0.0.1:8080");
    const estimateBefore = await evaluate(
      cdp,
      opts,
      "navigator.storage.estimate().then((e) => e.usage)",
    );
    marks.download = Date.now();
    await evaluate(
      cdp,
      opts,
      `document.getElementById("download-model").click()`,
    );
    const progress: string[] = [];
    let shotMid = false;
    while (Date.now() - marks.download < 900000) {
      await sleep(500);
      s = await state();
      if (progress.at(-1) !== s.state) progress.push(s.state);
      if (!shotMid && /取得中… [1-9]\d%/.test(s.state)) {
        shotMid = true;
        await screenshot(cdp, opts, "builtin-2-downloading.png");
      }
      if (s.state.startsWith("取得済み") || s.error) break;
    }
    marks.downloaded = Date.now();
    await screenshot(cdp, opts, "builtin-2-downloaded.png");
    const estimate = await evaluate(
      cdp,
      opts,
      "navigator.storage.estimate().then((e) => ({ usage: e.usage, quota: e.quota }))",
    );
    const persisted = await evaluate(
      cdp,
      opts,
      "navigator.storage.persisted()",
    );
    const percents = progress
      .map((t) => /取得中… (\d+)%/.exec(t)?.[1])
      .filter((x) => x !== undefined)
      .map(Number);
    record.download = {
      before,
      asLlama,
      seconds: Math.round((marks.downloaded - marks.download) / 1000),
      progressSamples: progress.length,
      progressFirst: progress.slice(0, 3),
      progressLast: progress.slice(-3),
      final: s,
      estimateBefore,
      estimate,
      persisted,
    };
    checks.optionsEngineRows =
      before.builtinRows &&
      !before.llamaRows &&
      asLlama.llamaRows &&
      !asLlama.builtinRows &&
      before.state.startsWith("未取得") &&
      !before.disabled;
    checks.downloadProgress =
      new Set(percents).size >= 3 &&
      percents.every((p, i) => i === 0 || p >= percents[i - 1]);
    checks.downloadDone =
      s.state === "取得済み（573MB）" && s.disabled && s.error === "";
    checks.storageAboutModel =
      estimate.usage - estimateBefore >= 573e6 &&
      estimate.usage - estimateBefore < 700e6;
  } finally {
    await chrome.close();
  }
  const { requests: net, truncated } = extensionNetLog(
    netLogOf("1"),
    extensionId,
  );
  const beforeRadio = net.filter((r) => r.time < marks.radio);
  const beforeDownload = net.filter(
    (r) => r.time >= marks.radio && r.time < marks.download,
  );
  const during = net.filter((r) => r.time >= marks.download);
  const hosts = [...new Set(during.map((r) => hostOf(r.url)))];
  record.netLog1 = {
    beforeRadio: beforeRadio.map((r) => r.url),
    radioToDownload: beforeDownload.map((r) => r.url),
    downloadHosts: hosts,
    downloadRequests: during.length,
    truncated,
  };
  // Until the helper chooses the local LLM on the options page, nothing at all: no external request, and no
  // llama-server request either. After it, only the saved URL's /v1/models (the local LLM's model list).
  checks.noRequestsBeforeLocalLlmChosen = beforeRadio.length === 0;
  checks.localLlmRadioOnlyModels = beforeDownload.every(
    (r) => r.url === "http://127.0.0.1:8080/v1/models",
  );
  checks.downloadOnlyHf = hosts.includes("huggingface.co") && hosts.every(isHf);
}

// Runs one of the existing helpers with the built-in engine on the kept profile; returns its exit code and checks.
function runHelper(name: string, script: string, args: string[]) {
  const t0 = Date.now();
  const r = spawnSync(
    process.execPath,
    [
      join(scriptsDir, script),
      ...args,
      "--builtin",
      `--profile=${profile}`,
      `--net-log=${netLogOf(name)}`,
    ],
    { encoding: "utf8", timeout: 1500000 },
  );
  writeFileSync(
    join(evidenceDir, `builtin-${name}.log`),
    `${r.stdout ?? ""}${r.stderr ?? ""}`,
  );
  const { requests: net, truncated } = extensionNetLog(
    netLogOf(name),
    extensionId,
  );
  return {
    netLogTruncated: truncated,
    exit: r.status,
    seconds: Math.round((Date.now() - t0) / 1000),
    externalRequests: net.filter((x) => external(x.url)).map((x) => x.url),
    hfRequests: net.filter((x) => isHf(hostOf(x.url))).length,
  };
}

// The parts of a prompt the offscreen document received.
const prompt = (r: WorkerRequest) => {
  const els = pfml3Elements(r.body?.prompt ?? "");
  const inputs = els.filter((e) => e.name === "input");
  const outputs = els.filter((e) => e.name === "output");
  return {
    context: els.find((e) => e.name === "context")?.body ?? "",
    history: inputs
      .slice(0, -1)
      .map((e, i) => ({ source: e.body, translation: outputs[i]?.body })),
    glossary: els.find((e) => e.name === "glossary")?.terms ?? [],
    input: inputs.at(-1)?.body ?? "",
    response: r.responseText,
  };
};
const neighbours = (c: string) => /^(Previous|Next) paragraph: /m.test(c);
const plain = (s: string) =>
  s.replace(/<\/?[a-z][a-z0-9-]*(?: id="\d+")?>/g, "");

// --- 4: serial with the glossary, then parallel; the prompts as the offscreen document receives them.
async function phasePrompts(): Promise<void> {
  const chrome = launchChrome({
    extraArgs: [
      "--window-size=1280,1000",
      `--log-net-log=${netLogOf("prompts")}`,
    ],
    keptUserDataDir: profile,
  });
  try {
    const { cdp } = chrome;
    const { sessionId: sw } = await loadExtensionAndAttachWorker(
      cdp,
      extensionPath,
    );
    const requests: WorkerRequest[] = [];
    await recordBuiltinRequests(cdp, sw, requests);
    const page = await openPage(cdp, REFERENCE_PAGE);
    const translate = async (name: string) => {
      const loaded = cdp.waitFor(
        "Page.loadEventFired",
        (_p, msg) => msg.sessionId === page.sessionId,
        60000,
      );
      await cdp.send("Page.navigate", { url: REFERENCE_PAGE }, page.sessionId);
      await loaded;
      await sleep(2000);
      await cdp.send("Target.activateTarget", { targetId: page.targetId });
      const from = requests.length;
      await cdp.send("Extensions.triggerAction", {
        id: extensionId,
        targetId: page.tab,
      });
      const count = () =>
        evaluate(
          cdp,
          page.sessionId,
          `document.querySelectorAll('[data-browser-translator="translated"]').length`,
        );
      let last = -1;
      let stableFor = 0;
      const t0 = Date.now();
      while (stableFor < 8 && Date.now() - t0 < 900000) {
        await sleep(1000);
        const n: number = await count();
        const idle = requests.slice(from).every((r) => r.finished);
        stableFor = n === last && n > 0 && idle ? stableFor + 1 : 0;
        last = n;
      }
      await evaluate(cdp, page.sessionId, "window.scrollTo(0, 0)");
      await screenshot(cdp, page.sessionId, `builtin-4-${name}.png`);
      return {
        translated: last,
        seconds: Math.round((Date.now() - t0) / 1000),
        sent: requests.slice(from),
      };
    };
    const serialOptions = await applyOptions(cdp, extensionId, sw, {
      screenshot: join(evidenceDir, "builtin-4-options-serial.png"),
      mode: "serial",
      display: "replace",
      glossary: GLOSSARY,
    });
    const serial = await translate("serial-glossary");
    const sp = serial.sent.map(prompt);
    const harness = sp.filter((p) =>
      /(?<![\p{L}\p{N}_])harness(?![\p{L}\p{N}_])/iu.test(plain(p.input)),
    );
    const withHistory = sp.filter((p) => p.history.length > 0);
    // Every history pair is an earlier request's input and the text the engine returned for it.
    const historyFromEarlier = withHistory.every((p) => {
      const i = sp.indexOf(p);
      return sp
        .slice(0, i)
        .some(
          (e) =>
            e.input === p.history[0].source &&
            e.response === p.history[0].translation,
        );
    });

    const parallelOptions = await applyOptions(cdp, extensionId, sw, {
      screenshot: join(evidenceDir, "builtin-4-options-parallel.png"),
      mode: "parallel",
    });
    const parallel = await translate("parallel");
    const pp = parallel.sent.map(prompt);
    record.prompts = {
      serialStored: serialOptions.stored,
      parallelStored: parallelOptions.stored,
      serial: {
        translated: serial.translated,
        seconds: serial.seconds,
        requests: sp.length,
        maxInFlight: maxInFlight(serial.sent),
        withHistory: withHistory.length,
        withGlossary: sp.filter((p) => p.glossary.length > 0).length,
        harnessPrompts: harness.length,
        samples: sp.slice(0, 3),
        glossarySample: harness.slice(0, 2),
      },
      parallel: {
        translated: parallel.translated,
        seconds: parallel.seconds,
        requests: pp.length,
        maxInFlight: maxInFlight(parallel.sent),
        withNeighbours: pp.filter((p) => neighbours(p.context)).length,
        samples: pp.slice(0, 2),
      },
    };
    checks.promptsSerialOneAtATime =
      sp.length > 0 && maxInFlight(serial.sent) === 1;
    checks.promptsSerialHistory =
      withHistory.length > 0 &&
      historyFromEarlier &&
      sp.every((p) => p.history.length <= 1 && !neighbours(p.context));
    checks.promptsGlossary =
      harness.length > 0 &&
      sp.every(
        (p) =>
          p.glossary.some(
            (g) => g.source === "harness" && g.target === "実行基盤",
          ) === harness.includes(p) &&
          !p.glossary.some((g) => g.source === "pi"),
      );
    checks.promptsParallelContext =
      pp.length > 0 &&
      maxInFlight(parallel.sent) > 1 &&
      pp.some((p) => neighbours(p.context)) &&
      pp.every((p) => p.history.length === 0);
    checks.promptsSettings =
      serial.sent.every((r) => [0, 0.3].includes(r.body?.temperature ?? -1)) &&
      serial.sent.every(
        (r) => !r.failed && ["stop", "length"].includes(r.finishReason ?? ""),
      );
    const finishReasons: Record<string, number> = {};
    for (const r of serial.sent) {
      const k = r.failed ? "failed" : String(r.finishReason);
      finishReasons[k] = (finishReasons[k] ?? 0) + 1;
    }
    record.serialFinishReasons = finishReasons;
  } finally {
    await chrome.close();
  }
  const { requests: net, truncated } = extensionNetLog(
    netLogOf("prompts"),
    extensionId,
  );
  record.netLogPrompts = { urls: net.map((r) => r.url), truncated };
  checks.promptsNoExternal = net.filter((r) => external(r.url)).length === 0;
}

// --- 5 (the second half): in one Chrome, CPU, then WebGPU saved while the CPU's completions are still running, then
// CPU again on a reloaded page. Each change loads the model again (a new "load_tensors" in the offscreen document's
// console) and no request fails (the old instance is exited only after its running completions).
async function phaseDeviceSwitch(): Promise<void> {
  const chrome = launchChrome({
    extraArgs: [
      "--window-size=1280,1000",
      `--log-net-log=${netLogOf("device-switch")}`,
    ],
    keptUserDataDir: profile,
  });
  try {
    const { cdp } = chrome;
    const { sessionId: sw } = await loadExtensionAndAttachWorker(
      cdp,
      extensionPath,
    );
    const offscreenConsole: ConsoleEntry[] = [];
    recordOffscreenConsole(cdp, extensionId, offscreenConsole);
    const requests: WorkerRequest[] = [];
    await recordBuiltinRequests(cdp, sw, requests);
    const save = (device: "cpu" | "webgpu", name: string) =>
      applyOptions(cdp, extensionId, sw, {
        screenshot: join(evidenceDir, `builtin-5-options-${name}.png`),
        mode: "parallel",
        display: "replace",
        device,
      });
    const stored: Record<string, unknown>[] = [
      (await save("cpu", "cpu")).stored,
    ];
    const page = await openPage(cdp, REFERENCE_PAGE);
    const translated = (): Promise<number> =>
      evaluate(
        cdp,
        page.sessionId,
        `document.querySelectorAll('[data-browser-translator="translated"]').length`,
      );
    const toggle = () =>
      cdp.send("Extensions.triggerAction", {
        id: extensionId,
        targetId: page.tab,
      });
    // Done when the translated count stays the same with nothing in flight.
    const waitDone = async () => {
      let last = -1;
      let stableFor = 0;
      const t0 = Date.now();
      while (stableFor < 8 && Date.now() - t0 < 900000) {
        await sleep(1000);
        const n = await translated();
        const idle = requests.every((r) => r.finished !== undefined);
        stableFor = n === last && n > 0 && idle ? stableFor + 1 : 0;
        last = n;
      }
      return last;
    };

    await toggle();
    const t0 = Date.now();
    let first = 0;
    while (first < 3 && Date.now() - t0 < 300000) {
      await sleep(500);
      first = await translated();
    }
    const runningAtSwitch = requests.filter(
      (r) => r.finished === undefined,
    ).length;
    stored.push((await save("webgpu", "webgpu")).stored);
    await cdp.send("Target.activateTarget", { targetId: page.targetId });
    const afterWebgpu = await waitDone();
    await evaluate(cdp, page.sessionId, "window.scrollTo(0, 0)");
    await screenshot(cdp, page.sessionId, "builtin-5-switch-webgpu.png");

    await toggle(); // off
    await sleep(1000);
    stored.push((await save("cpu", "cpu-again")).stored);
    const loaded = cdp.waitFor(
      "Page.loadEventFired",
      (_p, msg) => msg.sessionId === page.sessionId,
      60000,
    );
    await cdp.send("Page.navigate", { url: REFERENCE_PAGE }, page.sessionId);
    await loaded;
    await sleep(2000);
    await cdp.send("Target.activateTarget", { targetId: page.targetId });
    const fromCpuAgain = requests.length;
    await toggle();
    const afterCpuAgain = await waitDone();
    await evaluate(cdp, page.sessionId, "window.scrollTo(0, 0)");
    await screenshot(cdp, page.sessionId, "builtin-5-switch-cpu-again.png");

    const loads = modelLoads(offscreenConsole);
    // The devices of the requests in the order they were sent, runs of the same device merged.
    const devices = requests
      .map((r) => r.body?.device)
      .filter((d, i, all) => i === 0 || d !== all[i - 1]);
    const failed = requests.filter((r) => r.failed !== undefined);
    record.deviceSwitch = {
      stored,
      translatedBeforeSwitch: first,
      runningAtSwitch,
      afterWebgpu,
      afterCpuAgain,
      requests: requests.length,
      requestDevices: devices,
      cpuAgainRequests: requests.length - fromCpuAgain,
      failed: failed.map((r) => r.failed),
      modelLoads: loads,
      consoleErrors: offscreenConsole
        .filter((e) => e.type === "error")
        .map((e) => e.text),
    };
    writeFileSync(
      join(evidenceDir, "builtin-5-switch-offscreen-console.json"),
      `${JSON.stringify(offscreenConsole, null, 2)}\n`,
    );
    checks.deviceSwitchSaved =
      stored.map((x) => x.device).join() === "cpu,webgpu,cpu";
    checks.deviceSwitchWhileRunning = runningAtSwitch > 0;
    checks.deviceSwitchRequests =
      devices.join() === "cpu,webgpu,cpu" && failed.length === 0;
    // CPU, WebGPU, CPU: three loads, only the second on WebGPU.
    checks.deviceSwitchReloads =
      loads.length === 3 &&
      loads.every((l) => l.length > 0) &&
      loads.map((l) => l.includes("WebGPU")).join() === "false,true,false";
    checks.deviceSwitchTranslated = afterWebgpu > first && afterCpuAgain > 0;
  } finally {
    await chrome.close();
  }
  const { requests: net, truncated } = extensionNetLog(
    netLogOf("device-switch"),
    extensionId,
  );
  record.netLogDeviceSwitch = { urls: net.map((r) => r.url), truncated };
  checks.deviceSwitchNoExternal =
    net.filter((r) => external(r.url)).length === 0;
}

// 5: the reference page with each device (verify-translate.ts translate --device=…), then the switch in one Chrome.
async function phaseDevice(
  helpers: Record<string, ReturnType<typeof runHelper>>,
): Promise<void> {
  for (const [name, device] of [
    ["deviceCpu", "cpu"],
    ["deviceWebgpu", "webgpu"],
  ])
    helpers[name] = runHelper(name, "verify-translate.ts", [
      "translate",
      join(evidenceDir, `builtin-device-${device}`),
      `--device=${device}`,
    ]);
  await phaseDeviceSwitch();
}

// The offscreen document closes this long after its last completion (src/offscreen.ts).
const IDLE_CLOSE_MS = 5 * 60 * 1000;

// --- 6: in one Chrome, translate the reference page (the offscreen document is there at every sample while
// requests run), leave the tab in translation mode and wait: the document closes about 5 minutes after the last
// completion. Then reload, translate again: the document opens again and the model is loaded a second time.
async function phaseClose(): Promise<void> {
  const chrome = launchChrome({
    extraArgs: [
      "--window-size=1280,1000",
      `--log-net-log=${netLogOf("close")}`,
    ],
    keptUserDataDir: profile,
  });
  try {
    const { cdp } = chrome;
    const { sessionId: sw } = await loadExtensionAndAttachWorker(
      cdp,
      extensionPath,
    );
    const offscreenConsole: ConsoleEntry[] = [];
    recordOffscreenConsole(cdp, extensionId, offscreenConsole);
    const requests: WorkerRequest[] = [];
    await recordBuiltinRequests(cdp, sw, requests);
    const saved = await applyOptions(cdp, extensionId, sw, {
      screenshot: join(evidenceDir, "builtin-6-options.png"),
      mode: "parallel",
      display: "replace",
      device: "cpu",
    });
    const offscreenOpen = async () =>
      (await targets(cdp)).some((t) => t.url.endsWith("/offscreen.html"));
    const openBefore = await offscreenOpen();
    const page = await openPage(cdp, REFERENCE_PAGE);
    const translated = (): Promise<number> =>
      evaluate(
        cdp,
        page.sessionId,
        `document.querySelectorAll('[data-browser-translator="translated"]').length`,
      );
    // Translates until the count stays the same with nothing in flight; samples whether the offscreen document is
    // there while requests run.
    const translate = async (name: string) => {
      const from = requests.length;
      await cdp.send("Target.activateTarget", { targetId: page.targetId });
      await cdp.send("Extensions.triggerAction", {
        id: extensionId,
        targetId: page.tab,
      });
      const samplesWhileRunning: boolean[] = [];
      let last = -1;
      let stableFor = 0;
      const t0 = Date.now();
      while (stableFor < 8 && Date.now() - t0 < 900000) {
        await sleep(1000);
        const n = await translated();
        const sent = requests.slice(from);
        const idle = sent.every((r) => r.finished !== undefined);
        if (sent.length > 0 && !idle)
          samplesWhileRunning.push(await offscreenOpen());
        stableFor = n === last && n > 0 && idle ? stableFor + 1 : 0;
        last = n;
      }
      await evaluate(cdp, page.sessionId, "window.scrollTo(0, 0)");
      await screenshot(cdp, page.sessionId, `builtin-6-${name}.png`);
      const sent = requests.slice(from);
      return {
        translated: last,
        requests: sent.length,
        failed: sent.filter((r) => r.failed !== undefined).map((r) => r.failed),
        samplesWhileRunning,
        // Wall clock (ms) of the last response, from the service worker's clock.
        lastFinished: Math.max(
          ...sent.map(
            (r) => ((r.wallTime ?? 0) + (r.finished ?? 0) - r.started) * 1000,
          ),
        ),
      };
    };

    const first = await translate("first");
    // The tab stays in translation mode; the document is looked for every 5 seconds until it is gone.
    const fromWait = requests.length;
    const presentAt: number[] = [];
    let closedAt: number | undefined;
    while (Date.now() - first.lastFinished < IDLE_CLOSE_MS + 120000) {
      await sleep(5000);
      if (await offscreenOpen()) presentAt.push(Date.now());
      else {
        closedAt = Date.now();
        break;
      }
    }
    const badgeWhileWaiting = await evaluate(
      cdp,
      sw,
      `chrome.tabs.query({}).then((tabs) => chrome.action.getBadgeText({ tabId: tabs.find((t) => t.url === ${JSON.stringify(REFERENCE_PAGE)}).id }))`,
    );
    const requestsWhileWaiting = requests.length - fromWait;
    const lastPresent = presentAt.at(-1) ?? first.lastFinished;
    const closedAfterSeconds =
      closedAt === undefined
        ? undefined
        : Math.round((closedAt - first.lastFinished) / 1000);

    // Reloading the page ends translation mode; translating again opens the document again.
    const loaded = cdp.waitFor(
      "Page.loadEventFired",
      (_p, msg) => msg.sessionId === page.sessionId,
      60000,
    );
    await cdp.send("Page.navigate", { url: REFERENCE_PAGE }, page.sessionId);
    await loaded;
    await sleep(2000);
    const openBeforeReopen = await offscreenOpen();
    const second = await translate("reopened");
    const openAfterReopen = await offscreenOpen();
    const loads = modelLoads(offscreenConsole);
    record.close = {
      stored: saved.stored,
      openBefore,
      first: {
        ...first,
        samplesWhileRunning: first.samplesWhileRunning.length,
      },
      firstOpenWhileRunning: first.samplesWhileRunning.every(Boolean),
      badgeWhileWaiting,
      requestsWhileWaiting,
      presentSamples: presentAt.length,
      lastPresentAfterSeconds: Math.round(
        (lastPresent - first.lastFinished) / 1000,
      ),
      closedAfterSeconds,
      openBeforeReopen,
      second: {
        ...second,
        samplesWhileRunning: second.samplesWhileRunning.length,
      },
      secondOpenWhileRunning: second.samplesWhileRunning.every(Boolean),
      openAfterReopen,
      modelLoads: loads,
      consoleErrors: offscreenConsole
        .filter((e) => e.type === "error")
        .map((e) => e.text),
    };
    writeFileSync(
      join(evidenceDir, "builtin-6-offscreen-console.json"),
      `${JSON.stringify(offscreenConsole, null, 2)}\n`,
    );
    // The document is opened by the first request, not before.
    checks.closeOpenWhileTranslating =
      !openBefore &&
      first.requests > 0 &&
      first.failed.length === 0 &&
      first.samplesWhileRunning.length > 0 &&
      first.samplesWhileRunning.every(Boolean);
    // Still there just before 5 minutes and gone shortly after, with the tab still in translation mode (ON) and no
    // request meanwhile. The 5-second samples and the clock starting in the offscreen document a little before the
    // service worker sees the response give the margins.
    checks.closeAfterIdle =
      closedAfterSeconds !== undefined &&
      closedAfterSeconds >= IDLE_CLOSE_MS / 1000 - 5 &&
      closedAfterSeconds <= IDLE_CLOSE_MS / 1000 + 60 &&
      lastPresent - first.lastFinished >= IDLE_CLOSE_MS - 15000 &&
      badgeWhileWaiting === "ON" &&
      requestsWhileWaiting === 0;
    // Opened again by the next translation, which loads the model again (one load per open) and translates.
    checks.reopenTranslates =
      !openBeforeReopen &&
      openAfterReopen &&
      second.translated > 0 &&
      second.failed.length === 0 &&
      second.samplesWhileRunning.every(Boolean) &&
      loads.length === 2 &&
      loads.every((l) => l.length > 0);
  } finally {
    await chrome.close();
  }
  const { requests: net, truncated } = extensionNetLog(
    netLogOf("close"),
    extensionId,
  );
  record.netLogClose = { urls: net.map((r) => r.url), truncated };
  checks.closeNoExternal = net.filter((r) => external(r.url)).length === 0;
}

try {
  await phaseNoModelAndDownload();
  if (!checks.downloadDone) throw new Error("the model was not downloaded");
  const helpers: Record<string, ReturnType<typeof runHelper>> = {};
  record.helpers = helpers;
  const sub = join(evidenceDir, "builtin-helpers");
  if (only === undefined) {
    helpers.translate = runHelper("translate", "verify-translate.ts", [
      "translate",
      sub,
    ]);
    helpers.bilingual = runHelper("bilingual", "verify-translate.ts", [
      "bilingual",
      sub,
    ]);
    await phasePrompts();
    helpers.react = runHelper("react", "verify-react.ts", ["replace", sub]);
    helpers.reader = runHelper("reader", "verify-reader-translate.ts", [
      "replace",
      sub,
    ]);
  }
  if (only !== "close") await phaseDevice(helpers);
  if (only !== "device") await phaseClose();
  for (const [name, h] of Object.entries(helpers)) {
    checks[`${name}HelperPassed`] = h.exit === 0;
    checks[`${name}NoExternal`] = h.externalRequests.length === 0;
  }
  // Every helper and the prompts phase restarted Chrome with the same profile: none downloaded the model again.
  checks.restartNoHf = Object.values(helpers).every((h) => h.hfRequests === 0);
} catch (e) {
  record.error = String(e instanceof Error ? e.stack || e : e);
} finally {
  record.checks = checks;
  record.ok =
    record.error === undefined &&
    Object.keys(checks).length > 0 &&
    Object.values(checks).every(Boolean);
  record.finishedAt = new Date().toISOString();
  rmSync(workDir, { recursive: true, force: true });
  writeFileSync(
    join(evidenceDir, "builtin.json"),
    `${JSON.stringify(record, null, 2)}\n`,
  );
}
console.log(
  JSON.stringify(
    { checks: record.checks, ok: record.ok, error: record.error },
    null,
    2,
  ),
);
process.exit(record.ok ? 0 : 1);
