// Work Item 29: table cells, definition lists and figure captions (td, th, dt, dd, figcaption) on real pages.
// Usage: node scripts/verify-tables.ts <replace|bilingual> <evidenceDir> --server=<url> [pageUrl...]
//   --server: llama-server URL saved on the options page first (a port you own, e.g. http://127.0.0.1:18080).
//   pageUrl:  pages to translate one after another (default: GitHub durable README, MDN equality, Wikipedia HTTP,
//             a gist and an old GitHub diff whose code lines are table cells). Run the gist and the diff with
//             replace: the bilingual display leaves every td and th alone anyway.
// For each page: turn translation mode on with the toolbar action, scroll until no request is sent for a while,
// record every cell's text, marks and ⚠ before and after with the service worker's sent sources, screenshot the
// tables the checks look at, turn the mode off and compare the cells with the original. Each cell also records
// whether content.ts takes it for a line of code laid out in a table (codeRow, from computed styles); the sent form
// is rebuilt with src/text.ts toTagged and toPlain. Writes tables-<display>.json; a check is null when the page no
// longer has the cells it looks at.
// Run `pnpm run build` first so dist/ is up to date.
import { mkdirSync, writeFileSync } from "node:fs";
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
  type WorkerRequest,
  applyOptions,
  pfml3Elements,
  recordWorkerRequests,
} from "./extension.ts";
import { type InlineNode, toPlain, toTagged } from "../src/text.ts";

const GIST = "https://gist.github.com/mbostock/1353700";
const OLD_DIFF = "https://github.com/d3/d3-array/pull/250/files";
const DURABLE =
  "https://github.com/earendil-works/pi/tree/main/packages/durable";
const MDN_EQUALITY =
  "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Equality_comparisons_and_sameness";
const WIKIPEDIA_HTTP = "https://en.wikipedia.org/wiki/HTTP";

const args = process.argv.slice(2);
const option = (name: string) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const serverUrl = option("server");
const [display, evidenceDir, ...pageArgs] = args.filter(
  (a) => !a.startsWith("--"),
);
if (
  (display !== "replace" && display !== "bilingual") ||
  !evidenceDir ||
  !serverUrl
) {
  console.error(
    "usage: node scripts/verify-tables.ts <replace|bilingual> <evidenceDir> --server=<url> [pageUrl...]",
  );
  process.exit(2);
}
const pageUrls =
  pageArgs.length > 0
    ? pageArgs
    : [DURABLE, MDN_EQUALITY, WIKIPEDIA_HTTP, GIST, OLD_DIFF];
const extensionPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "dist",
);
mkdirSync(evidenceDir, { recursive: true });

// Runs in the page: every td, th, dt, dd and figcaption in document order. text is without the extension's
// inserted elements; inserted holds the text of its own bilingual translation (a child); failed its ⚠ titles.
// inline: the cell as content.ts toInline builds it (elements without text have no children; the extension's
// inserted elements are left out), turned into the sent text by src/text.ts toTagged / toPlain on the Node side.
// hasBlock: it holds a block with text (its inner paragraphs are translated instead). codeOnly: all its text is
// inside code. link: the cell's only content is one link. column: the text of the first row's cell above.
// codeRow (td, th only): content.ts isCodeRowCell, a line of code laid out in a table: every text node with English
// letters outside code and the inserted elements is in an element whose computed white-space-collapse is
// preserve or break-spaces.
const CELLS = `(() => {
  const ins = '[data-browser-translator="inserted"]';
  const isIns = (n) => n.nodeType === 1 && n.getAttribute("data-browser-translator") === "inserted";
  const collapse = (s) => s.replace(/\\s+/g, " ").trim();
  const bare = (el) => {
    const copy = el.cloneNode(true);
    for (const m of copy.querySelectorAll(ins)) m.remove();
    return copy;
  };
  const toInline = (parent) => {
    const nodes = [];
    for (const x of parent.childNodes) {
      if (x.nodeType === 3) nodes.push(x.textContent);
      else if (x.nodeType === 1 && !isIns(x))
        nodes.push({ kind: x.localName, children: x.textContent.trim() !== "" ? toInline(x) : [] });
    }
    return nodes;
  };
  const codeRow = (c) => {
    if (c.localName !== "td" && c.localName !== "th") return false;
    const parents = [];
    const walk = (n) => {
      for (const x of n.childNodes) {
        if (x.nodeType === 3) { if (/[A-Za-z]/.test(x.textContent)) parents.push(n); }
        else if (x.nodeType === 1 && !isIns(x) && x.localName !== "code") walk(x);
      }
    };
    walk(c);
    return parents.length > 0 && parents.every((p) => {
      const w = getComputedStyle(p).whiteSpaceCollapse;
      return w === "preserve" || w === "break-spaces";
    });
  };
  const tables = [...document.querySelectorAll("table")];
  return [...document.querySelectorAll("td, th, dt, dd, figcaption")].map((c, i) => {
    const copy = bare(c);
    const nodes = [...copy.childNodes].filter((n) => !(n.nodeType === 3 && !/\\S/.test(n.textContent)));
    const texts = [];
    const walk = (n) => { for (const x of n.childNodes) x.nodeType === 3 ? texts.push(x) : walk(x); };
    walk(copy);
    const table = c.closest("table");
    const header = table && (c.localName === "td" || c.localName === "th") ? table.rows[0]?.cells[c.cellIndex] : undefined;
    return {
      i,
      tag: c.localName,
      inMain: !!c.closest("article.markdown-body, main, .mw-parser-output"),
      table: table ? tables.indexOf(table) : -1,
      column: header && header !== c ? collapse(bare(header).textContent) : null,
      text: collapse(copy.textContent),
      inline: toInline(c),
      html: c.outerHTML,
      mark: c.getAttribute("data-browser-translator"),
      inserted: [...c.children].filter((m) => m.matches(ins + '[lang="ja"]')).map((m) => collapse(m.textContent)),
      failed: [...c.children].filter((m) => m.matches(ins) && (m.title || "").startsWith("翻訳できませんでした")).map((m) => m.title),
      hasBlock: [...copy.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, td, th, dt, dd, figcaption, pre, ul, ol, div, table, blockquote")]
        .some((b) => /\\S/.test(b.textContent)),
      codeOnly: copy.querySelector("code") !== null &&
        texts.every((t) => !/\\S/.test(t.textContent) || t.parentElement?.closest("code")),
      link: nodes.length === 1 && nodes[0].localName === "a"
        ? { text: collapse(nodes[0].textContent), href: nodes[0].getAttribute("href") }
        : null,
      codeRow: codeRow(c),
    };
  });
})()`;

interface Cell {
  i: number;
  tag: string;
  inMain: boolean;
  table: number;
  column: string | null;
  text: string;
  inline: InlineNode[];
  html: string;
  mark: string | null;
  inserted: string[];
  failed: string[];
  hasBlock: boolean;
  codeOnly: boolean;
  link: { text: string; href: string | null } | null;
  codeRow: boolean;
}

// The cell as content.ts sends it: tagged (the first attempts) or its text alone (the last), whitespace collapsed.
const collapseSent = (s: string) => s.replace(/\s+/g, " ").trim();
const taggedOf = (c: Cell) => collapseSent(toTagged(c.inline).text);
const plainOf = (c: Cell) => collapseSent(toPlain(c.inline));

const JA = /[\u3040-\u30ff\u4e00-\u9fff]/;
const sentSource = (r: WorkerRequest) =>
  pfml3Elements(r.body?.prompt ?? "")
    .filter((e) => e.name === "input")
    .at(-1)?.body ?? "";

// A check over the cells it looks at: null when there are none (the external page changed).
const every = <T>(items: T[], ok: (item: T) => boolean): boolean | null =>
  items.length === 0 ? null : items.every(ok);

const chrome = launchChrome({ extraArgs: ["--window-size=1280,1000"] });
const record: Record<string, unknown> = {
  display,
  serverUrl,
  pageUrls,
  extensionPath,
  startedAt: new Date().toISOString(),
};
const checks: Record<string, boolean | null> = {};
const pages: Record<string, unknown>[] = [];
record.pages = pages;
try {
  const { cdp } = chrome;
  record.chrome = (await cdp.send("Browser.getVersion")).product;
  const { extensionId, sessionId: sw } = await loadExtensionAndAttachWorker(
    cdp,
    extensionPath,
  );
  record.extensionId = extensionId;
  const requests = await recordWorkerRequests(cdp, sw);
  const options = await applyOptions(cdp, extensionId, sw, {
    url: serverUrl,
    display,
    screenshot: join(evidenceDir, `tables-${display}-options.png`),
  });
  record.options = { saveStatus: options.saveStatus, stored: options.stored };
  checks.optionsSaved =
    options.stored.engine === "llama" &&
    options.stored.url === serverUrl &&
    options.stored.display === display;

  for (const pageUrl of pageUrls) {
    const kind = pageUrl.includes("/packages/durable")
      ? "durable"
      : pageUrl.includes("Equality_comparisons")
        ? "mdn"
        : pageUrl.includes("wikipedia.org/wiki/HTTP")
          ? "wikipedia"
          : pageUrl.includes("gist.github.com/")
            ? "gist"
            : /github\.com\/[^/]+\/[^/]+\/pull\/\d+\/files/.test(pageUrl)
              ? "diff"
              : `page${pages.length}`;
    const page: Record<string, unknown> = { kind, pageUrl };
    pages.push(page);
    await translatePage(cdp, extensionId, sw, requests, kind, pageUrl, page);
  }
} catch (e) {
  record.error = String(e instanceof Error ? e.stack || e : e);
} finally {
  record.checks = checks;
  const values = Object.values(checks);
  record.notApplicable = Object.keys(checks).filter((k) => checks[k] === null);
  record.ok =
    record.error === undefined &&
    values.some((v) => v === true) &&
    values.every((v) => v !== false);
  record.finishedAt = new Date().toISOString();
  await chrome.close();
  writeFileSync(
    join(evidenceDir, `tables-${display}.json`),
    `${JSON.stringify(record, null, 2)}\n`,
  );
}
console.log(
  JSON.stringify(
    {
      ok: record.ok,
      error: record.error,
      checks,
      notApplicable: record.notApplicable,
    },
    null,
    2,
  ),
);
process.exit(record.ok ? 0 : 1);

async function translatePage(
  cdp: CdpPipe,
  extensionId: string,
  sw: string,
  requests: WorkerRequest[],
  kind: string,
  pageUrl: string,
  out: Record<string, unknown>,
): Promise<void> {
  const check = (name: string, value: boolean | null) => {
    checks[`${kind}.${name}`] = value;
  };
  const { targetId }: { targetId: string } = await cdp.send(
    "Target.createTarget",
    { url: "about:blank" },
  );
  const { sessionId: page }: { sessionId: string } = await cdp.send(
    "Target.attachToTarget",
    { targetId, flatten: true },
  );
  await cdp.send("Page.enable", {}, page);
  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false },
    page,
  );
  const loaded = cdp.waitFor(
    "Page.loadEventFired",
    (_p, msg) => msg.sessionId === page,
    60000,
  );
  await cdp.send("Page.navigate", { url: pageUrl }, page);
  await loaded;
  await sleep(3000);
  await cdp.send("Target.activateTarget", { targetId });
  const href: string = await evaluate(cdp, page, "location.href");
  const {
    targetInfos: tabs,
  }: { targetInfos: { targetId: string; url: string }[] } = await cdp.send(
    "Target.getTargets",
    { filter: [{ type: "tab" }] },
  );
  const tabTarget = tabs.find((t) => t.url === href)?.targetId;
  if (!tabTarget) throw new Error(`tab target of ${href} not found`);
  // Same entry as a real toolbar click: chrome.action.onClicked fires in the service worker.
  const clickToolbarButton = () =>
    cdp.send("Extensions.triggerAction", {
      id: extensionId,
      targetId: tabTarget,
    });

  const before: Cell[] = await evaluate(cdp, page, CELLS);
  const from = requests.length;
  await clickToolbarButton();
  // Without the tabs permission the URL becomes visible only after the click grants activeTab.
  const tabId: number = await evaluate(
    cdp,
    sw,
    `chrome.tabs.query({}).then((tabs) => tabs.find((t) => t.url === ${JSON.stringify(href)}).id)`,
  );
  const badge = (): Promise<string> =>
    evaluate(cdp, sw, `chrome.action.getBadgeText({ tabId: ${tabId} })`);
  await sleep(1000);
  out.badgeOn = await badge();

  // Scroll to the end so every paragraph is seen visible at some point; done at the end of the page when no
  // request has been sent or finished for 8 s.
  const completions = () =>
    requests.slice(from).filter((r) => r.url.endsWith("/v1/completions"));
  const t0 = Date.now();
  let last = -1;
  let quiet = 0;
  while (quiet < 8 && Date.now() - t0 < 600000) {
    const atEnd: boolean = await evaluate(
      cdp,
      page,
      "(() => { window.scrollBy(0, 600); return scrollY + innerHeight >= document.documentElement.scrollHeight - 2; })()",
    );
    await sleep(1000);
    const sent = completions();
    const finished = sent.filter((r) => r.finished !== undefined).length;
    const idle = finished === sent.length;
    quiet =
      atEnd && idle && sent.length === last && sent.length > 0 ? quiet + 1 : 0;
    last = sent.length;
  }
  out.translateSeconds = Math.round((Date.now() - t0) / 1000);
  const after: Cell[] = await evaluate(cdp, page, CELLS);
  const sent = completions().map((r) => ({
    source: sentSource(r),
    response: r.responseText,
    finish: r.finishReason,
    failed: r.failed,
  }));
  out.requests = sent.length;
  out.sent = sent;
  // A cell was sent when a request's source is its tagged form (the first attempts) or its text alone (the last).
  const sentSources = new Set(sent.map((s) => s.source));
  const wasSent = (c: Cell) =>
    sentSources.has(taggedOf(c)) || sentSources.has(plainOf(c));

  const pair = before.map((b) => ({ b, a: after[b.i] }));
  out.cellCount = { before: before.length, after: after.length };
  out.cells = pair.map(({ b, a }) => ({
    i: b.i,
    tag: b.tag,
    inMain: b.inMain,
    table: b.table,
    column: b.column,
    before: b.text,
    after: a?.text,
    mark: a?.mark,
    inserted: a?.inserted,
    failed: a?.failed,
    hasBlock: b.hasBlock,
    codeOnly: b.codeOnly,
    link: b.link,
    codeRow: b.codeRow,
    tagged: taggedOf(b),
    sent: wasSent(b),
  }));

  const notSentAndKept = ({ b, a }: { b: Cell; a?: Cell }) =>
    !wasSent(b) &&
    a !== undefined &&
    a.text === b.text &&
    a.mark === null &&
    a.inserted.length === 0 &&
    a.failed.length === 0;
  const translated = ({ a }: { b: Cell; a?: Cell }) =>
    a !== undefined &&
    a.failed.length === 0 &&
    (display === "replace"
      ? a.mark === "translated" && JA.test(a.text)
      : a.inserted.some((t) => JA.test(t)));
  const tablesShown = new Set<number>();
  const show = (cells: { b: Cell }[]) => {
    for (const { b } of cells) if (b.table >= 0) tablesShown.add(b.table);
  };

  check("badgeOn", out.badgeOn === "ON");
  check("cellCountUnchanged", before.length === after.length);
  // Bilingual: no translation is added in a table cell.
  if (display === "bilingual") {
    const cells = pair.filter(({ b }) => b.tag === "td" || b.tag === "th");
    check(
      "bilingualTableCellsUntouched",
      every(
        cells,
        ({ a }) =>
          a !== undefined &&
          a.inserted.length === 0 &&
          a.failed.length === 0 &&
          a.mark === null,
      ),
    );
  }

  out.codeRowCells = {
    count: pair.filter(({ b }) => b.codeRow).length,
    sent: pair.filter(({ b }) => b.codeRow && wasSent(b)).length,
  };
  // The checked td and th cells of a page are not taken for lines of code (requirement 3b).
  const checkNotCodeRows = (cells: { b: Cell }[]) =>
    check(
      "checkedCellsNotCodeRows",
      every(
        cells.filter(({ b }) => b.tag === "td" || b.tag === "th"),
        ({ b }) => !b.codeRow,
      ),
    );

  if (kind === "durable") {
    const readme = pair.filter(({ b }) => b.inMain && b.table >= 0);
    // The description columns: their cells with English words.
    const notes = readme.filter(
      ({ b }) =>
        b.tag === "td" &&
        (b.column === "Notes" || b.column === "Shows") &&
        !b.hasBlock &&
        !b.codeOnly &&
        /[a-z]/.test(b.text),
    );
    // The file-name link cells of the examples table (13-chat ... 47-fit-images).
    const files = readme.filter(
      ({ b }) => b.tag === "td" && b.column === "Example" && b.link !== null,
    );
    out.fileLinkCells = files.map(({ b }) => b.text);
    show([...notes, ...files]);
    checkNotCodeRows([...notes, ...files]);
    if (display === "replace") check("notesJapanese", every(notes, translated));
    check("fileLinkCellsNotSent", every(files, notSentAndKept));
  } else if (kind === "mdn") {
    const codeOnly = pair.filter(
      ({ b }) => (b.tag === "td" || b.tag === "th") && b.inMain && b.codeOnly,
    );
    out.codeOnlyCells = [...new Set(codeOnly.map(({ b }) => b.text))];
    show(codeOnly.slice(0, 1));
    checkNotCodeRows(codeOnly);
    check("codeOnlyCellsNotSent", every(codeOnly, notSentAndKept));
  } else if (kind === "wikipedia") {
    const main = pair.filter(({ b }) => b.inMain);
    // One upper-case word in a dt or th (GET, DELETE, CONNECT, ...).
    const upper = main.filter(
      ({ b }) => (b.tag === "dt" || b.tag === "th") && /^[A-Z]+$/.test(b.text),
    );
    out.upperWordCells = upper.map(({ b }) => `${b.tag} ${b.text}`);
    const hasDeleteConnect = ["DELETE", "CONNECT"].every((w) =>
      upper.some(({ b }) => b.text === w),
    );
    check(
      "upperWordsNotSent",
      hasDeleteConnect ? every(upper, notSentAndKept) : null,
    );
    const requestMethods = main.filter(
      ({ b }) => b.tag === "th" && b.text === "Request methods",
    );
    const yesNo = main.filter(
      ({ b }) => b.tag === "td" && (b.text === "Yes" || b.text === "No"),
    );
    const timBernersLee = main.filter(
      ({ b }) => b.tag === "figcaption" && b.text === "Tim Berners-Lee",
    );
    const figcaptions = main.filter(
      ({ b }) => b.tag === "figcaption" && !b.hasBlock && /[a-z]/.test(b.text),
    );
    const dds = main.filter(
      ({ b }) => b.tag === "dd" && !b.hasBlock && /[a-z]/.test(b.text),
    );
    // A dt with a sentence (not one word): translated like the other definition-list items.
    const sentenceDts = main.filter(
      ({ b }) =>
        b.tag === "dt" &&
        !b.hasBlock &&
        /\s/.test(b.text) &&
        /[a-z]/.test(b.text),
    );
    out.sentenceDts = sentenceDts.map(({ b }) => b.text);
    show([...requestMethods, ...yesNo]);
    checkNotCodeRows([...upper, ...requestMethods, ...yesNo]);
    check("dtTranslated", every(sentenceDts, translated));
    if (display === "replace") {
      check("requestMethodsTranslated", every(requestMethods, translated));
      check("yesNoTranslated", every(yesNo, translated));
    }
    check("timBernersLeeTranslated", every(timBernersLee, translated));
    check("figcaptionsTranslated", every(figcaptions, translated));
    check("ddTranslated", every(dds, translated));
  } else if (kind === "gist" || kind === "diff") {
    // Lines of code laid out in a table (requirement 3b): not sent, left as they are.
    const codeRows = pair.filter(({ b }) => b.codeRow);
    show(codeRows);
    check("codeRowCellsNotSent", every(codeRows, notSentAndKept));
  }

  // Screenshots of the tables the checks look at, clipped to each table.
  const shots: string[] = [];
  for (const t of [...tablesShown].slice(0, 3)) {
    const r = await evaluate(
      cdp,
      page,
      `(() => { const b = document.querySelectorAll("table")[${t}].getBoundingClientRect(); return { x: b.left + scrollX, y: b.top + scrollY, w: b.width, h: b.height }; })()`,
    );
    const { data }: { data: string } = await cdp.send(
      "Page.captureScreenshot",
      {
        format: "png",
        captureBeyondViewport: true,
        clip: {
          x: r.x,
          y: r.y,
          width: Math.max(r.w, 1),
          height: Math.min(Math.max(r.h, 1), 4000),
          scale: 1,
        },
      },
      page,
    );
    const name = `tables-${display}-${kind}-table${t}.png`;
    writeFileSync(join(evidenceDir, name), Buffer.from(data, "base64"));
    shots.push(name);
  }
  out.screenshots = shots;

  // Off: every cell is as before and no mark is left.
  await clickToolbarButton();
  await sleep(1000);
  const off: Cell[] = await evaluate(cdp, page, CELLS);
  const offDiffs = before
    .filter((b) => off[b.i]?.html !== b.html)
    .map((b) => ({
      i: b.i,
      before: b.html.slice(0, 300),
      off: off[b.i]?.html.slice(0, 300),
    }));
  out.offDiffs = offDiffs.slice(0, 5);
  out.offMarkers = await evaluate(
    cdp,
    page,
    "document.querySelectorAll('[data-browser-translator]').length",
  );
  out.offBadge = await badge();
  check(
    "offRestoresCells",
    before.length === off.length &&
      offDiffs.length === 0 &&
      out.offMarkers === 0,
  );
  check("offBadgeCleared", out.offBadge === "");
  await cdp.send("Target.closeTarget", { targetId });
}
