// Work Item 31: an article written in a read-only Draft.js editor (an article on x.com when logged in), and the
// editable elements below it (a Draft.js post box, a contenteditable div with a p).
// Usage: node scripts/verify-draftjs.ts <replace|bilingual> <evidenceDir> --server=<url>
//   --server: llama-server URL saved on the options page first (a port you own, e.g. http://127.0.0.1:18080).
// Serves test/fixtures/draftjs-article.html from a Node http server on 127.0.0.1 (a free port the OS picks, closed
// at the end), turns translation mode on with the toolbar action, waits until no request is sent for a while, and
// records every Draft.js block, its outer data-block element, the editable p, their text, marks, ⚠ and inserted
// translations before and after, with the service worker's sent sources (a block's sent form is rebuilt with
// src/text.ts toTagged and toPlain). Turns the mode off and compares the DOM with the original. Writes
// draftjs-<display>.json and screenshots.
// Run `pnpm run build` first so dist/ is up to date.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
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

const args = process.argv.slice(2);
const option = (name: string) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const serverUrl = option("server");
const [display, evidenceDir] = args.filter((a) => !a.startsWith("--"));
if (
  (display !== "replace" && display !== "bilingual") ||
  !evidenceDir ||
  !serverUrl
) {
  console.error(
    "usage: node scripts/verify-draftjs.ts <replace|bilingual> <evidenceDir> --server=<url>",
  );
  process.exit(2);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const extensionPath = join(root, "dist");
const fixture = readFileSync(
  join(root, "test", "fixtures", "draftjs-article.html"),
);
mkdirSync(evidenceDir, { recursive: true });

// Runs in the page. blocks: every .public-DraftStyleDefault-block in document order (kind "article" inside the
// read-only editor, "postBox" inside the editable one) with its outer data-block element; outers: every
// [data-block] element (div, h2, li, section); editableP: the p inside the contenteditable div. text is without the
// extension's inserted elements; inserted holds the text and link hrefs of its own bilingual translation (a child);
// failed its ⚠ titles; links the hrefs of the links outside the inserted elements. inline: the element as content.ts
// toInline builds it, turned into the sent text by src/text.ts toTagged / toPlain on the Node side.
const OBSERVE = `(() => {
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
  const describe = (el) => {
    const copy = bare(el);
    return {
      tag: el.localName,
      text: collapse(copy.textContent),
      inline: toInline(el),
      html: el.outerHTML,
      mark: el.getAttribute("data-browser-translator"),
      links: [...copy.querySelectorAll("a")].map((a) => a.getAttribute("href")),
      inserted: [...el.children].filter((m) => m.matches(ins + '[lang="ja"]')).map((m) => ({
        text: collapse(m.textContent),
        links: [...m.querySelectorAll("a")].map((a) => a.getAttribute("href")),
      })),
      failed: [...el.children].filter((m) => m.matches(ins) && (m.title || "").startsWith("翻訳できませんでした")).map((m) => m.title),
    };
  };
  const article = document.querySelector('[data-testid="longformRichTextComponent"]');
  return {
    blocks: [...document.querySelectorAll(".public-DraftStyleDefault-block")].map((b, i) => ({
      i,
      kind: article.contains(b) ? "article" : "postBox",
      outerTag: b.closest("[data-block]")?.localName ?? null,
      ...describe(b),
    })),
    outers: [...document.querySelectorAll("[data-block]")].map((o, i) => ({ i, ...describe(o) })),
    editableP: describe(document.querySelector("#plain-editor p")),
    editables: [...document.querySelectorAll('[contenteditable="true"]')].map((e) => e.outerHTML),
    body: document.body.outerHTML,
    marks: document.querySelectorAll("[data-browser-translator]").length,
  };
})()`;

interface Described {
  tag: string;
  text: string;
  inline: InlineNode[];
  html: string;
  mark: string | null;
  links: (string | null)[];
  inserted: { text: string; links: (string | null)[] }[];
  failed: string[];
}
interface Block extends Described {
  i: number;
  kind: "article" | "postBox";
  outerTag: string | null;
}
interface Observed {
  blocks: Block[];
  outers: (Described & { i: number })[];
  editableP: Described;
  editables: string[];
  body: string;
  marks: number;
}

const collapseSent = (s: string) => s.replace(/\s+/g, " ").trim();
const taggedOf = (d: Described) => collapseSent(toTagged(d.inline).text);
const plainOf = (d: Described) => collapseSent(toPlain(d.inline));

// Not sent and left as it was: the same outerHTML, no mark, translation or ⚠.
const kept = (b: Described, a: Described | undefined) =>
  a !== undefined &&
  a.html === b.html &&
  a.mark === null &&
  a.inserted.length === 0 &&
  a.failed.length === 0;

const JA = /[\u3040-\u30ff\u4e00-\u9fff]/;
const sentSource = (r: WorkerRequest) =>
  pfml3Elements(r.body?.prompt ?? "")
    .filter((e) => e.name === "input")
    .at(-1)?.body ?? "";

const server = createServer((req, res) => {
  if (req.url === "/draftjs-article.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(fixture);
  } else {
    res.writeHead(404);
    res.end();
  }
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const address = server.address();
if (address === null || typeof address === "string")
  throw new Error("the fixture server has no port");
const pageUrl = `http://127.0.0.1:${address.port}/draftjs-article.html`;

const chrome = launchChrome({ extraArgs: ["--window-size=1280,1000"] });
const record: Record<string, unknown> = {
  display,
  serverUrl,
  pageUrl,
  extensionPath,
  startedAt: new Date().toISOString(),
};
const checks: Record<string, boolean> = {};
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
    screenshot: join(evidenceDir, `draftjs-${display}-options.png`),
  });
  record.options = { saveStatus: options.saveStatus, stored: options.stored };
  checks.optionsSaved =
    options.stored.engine === "llama" &&
    options.stored.url === serverUrl &&
    options.stored.display === display;
  await translateFixture(cdp, extensionId, sw, requests);
} catch (e) {
  record.error = String(e instanceof Error ? e.stack || e : e);
} finally {
  record.checks = checks;
  const values = Object.values(checks);
  record.ok =
    record.error === undefined && values.length > 0 && values.every(Boolean);
  record.finishedAt = new Date().toISOString();
  await chrome.close();
  await new Promise<void>((r) => server.close(() => r()));
  writeFileSync(
    join(evidenceDir, `draftjs-${display}.json`),
    `${JSON.stringify(record, null, 2)}\n`,
  );
}
console.log(
  JSON.stringify({ ok: record.ok, error: record.error, checks }, null, 2),
);
process.exit(record.ok ? 0 : 1);

async function translateFixture(
  cdp: CdpPipe,
  extensionId: string,
  sw: string,
  requests: WorkerRequest[],
): Promise<void> {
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
  await sleep(1000);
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
  const screenshot = async (name: string) => {
    const { data }: { data: string } = await cdp.send(
      "Page.captureScreenshot",
      { format: "png", captureBeyondViewport: true },
      page,
    );
    writeFileSync(
      join(evidenceDir, `draftjs-${display}-${name}.png`),
      Buffer.from(data, "base64"),
    );
  };

  const before: Observed = await evaluate(cdp, page, OBSERVE);
  await screenshot("1-before");
  const from = requests.length;
  await clickToolbarButton();
  const tabId: number = await evaluate(
    cdp,
    sw,
    `chrome.tabs.query({}).then((tabs) => tabs.find((t) => t.url === ${JSON.stringify(href)}).id)`,
  );
  const badge = (): Promise<string> =>
    evaluate(cdp, sw, `chrome.action.getBadgeText({ tabId: ${tabId} })`);
  await sleep(1000);
  record.badgeOn = await badge();

  // Done when no request has been sent or finished for 8 s.
  const completions = () =>
    requests.slice(from).filter((r) => r.url.endsWith("/v1/completions"));
  const t0 = Date.now();
  let last = -1;
  let quiet = 0;
  while (quiet < 8 && Date.now() - t0 < 300000) {
    await sleep(1000);
    const sent = completions();
    const idle = sent.every((r) => r.finished !== undefined);
    quiet = idle && sent.length === last && sent.length > 0 ? quiet + 1 : 0;
    last = sent.length;
  }
  record.translateSeconds = Math.round((Date.now() - t0) / 1000);
  const after: Observed = await evaluate(cdp, page, OBSERVE);
  await screenshot("2-translated");
  const sent = completions().map((r) => ({
    source: sentSource(r),
    first: (r.body?.temperature ?? 0) === 0,
    response: r.responseText,
    finish: r.finishReason,
    failed: r.failed,
  }));
  record.requests = sent.length;
  record.sent = sent;

  // First attempts of the tagged form (temperature 0; the retry samples at 0.3): a paragraph is taken once.
  const sentAt = (source: string) =>
    sent.filter((s) => s.first && s.source === source).length;
  const everSent = (d: Described) =>
    sent.some((s) => s.source === taggedOf(d) || s.source === plainOf(d));
  // Sent with its text alone (the last attempt, after the tags never matched): its links are not kept.
  const sentPlain = (d: Described) =>
    taggedOf(d) !== plainOf(d) && sent.some((s) => s.source === plainOf(d));

  const pairs = before.blocks.map((b) => ({ b, a: after.blocks[b.i] }));
  const articleBlocks = pairs.filter(
    ({ b }) => b.kind === "article" && /[A-Za-z]/.test(b.text),
  );
  const postBox = pairs.filter(({ b }) => b.kind === "postBox");
  const linkBlocks = articleBlocks.filter(({ b }) => b.links.length > 0);
  const translated = (a: Block | undefined) =>
    a !== undefined &&
    a.failed.length === 0 &&
    (display === "replace"
      ? a.mark === "translated" && JA.test(a.text)
      : a.inserted.some((t) => JA.test(t.text)));

  record.blocks = pairs.map(({ b, a }) => ({
    i: b.i,
    kind: b.kind,
    outerTag: b.outerTag,
    before: b.text,
    after: a?.text,
    mark: a?.mark,
    inserted: a?.inserted,
    failed: a?.failed,
    linksBefore: b.links,
    linksAfter: a?.links,
    tagged: taggedOf(b),
    firstAttempts: sentAt(taggedOf(b)),
    sentPlain: sentPlain(b),
  }));
  record.outers = before.outers.map((o) => ({
    i: o.i,
    tag: o.tag,
    tagged: taggedOf(o).slice(0, 200),
    sent: sent.some((s) => s.source === taggedOf(o)),
  }));
  record.articleBlockCount = articleBlocks.length;
  record.outerTags = [...new Set(articleBlocks.map(({ b }) => b.outerTag))];

  // Links kept in the translation: replace, the block's own a with the same href; bilingual, in the inserted span.
  const linksAfter = (a: Block | undefined) =>
    display === "replace" ? (a?.links ?? []) : (a?.inserted[0]?.links ?? []);
  const linkResults = linkBlocks.map(({ b, a }) => ({
    i: b.i,
    hrefs: b.links,
    kept: b.links.every((h) => linksAfter(a).includes(h)),
    sentPlain: sentPlain(b),
    translated: translated(a),
  }));
  record.linkBlocks = linkResults;
  // Recorded value: link paragraphs that became text alone (the tags never matched).
  record.linkBlocksTextOnly = linkResults.filter((l) => !l.kept).length;

  checks.badgeOn = record.badgeOn === "ON";
  checks.blockCountUnchanged =
    before.blocks.length === after.blocks.length &&
    before.outers.length === after.outers.length;
  // The fixture's article has blocks in div, h2 and li outer elements.
  checks.articleHasDivH2LiBlocks = ["div", "h2", "li"].every((t) =>
    articleBlocks.some(({ b }) => b.outerTag === t),
  );
  checks.articleBlocksSentOnce = articleBlocks.every(
    ({ b }) => sentAt(taggedOf(b)) === 1,
  );
  checks.articleBlocksTranslated = articleBlocks.every(({ a }) =>
    translated(a),
  );
  checks.noFailureMarks = after.blocks.every((a) => a.failed.length === 0);
  // Nothing else is sent: every request is the tagged form or the text alone of an English article block.
  checks.onlyArticleBlocksSent = sent.every((s) =>
    articleBlocks.some(
      ({ b }) => taggedOf(b) === s.source || plainOf(b) === s.source,
    ),
  );
  // The outer h2, li and div[data-block] (and the image section) are not sent themselves.
  checks.outerElementsNotSent = before.outers.every(
    (o) => !sent.some((s) => s.source === taggedOf(o)),
  );
  checks.imageSectionKept = before.outers
    .filter((o) => o.tag === "section")
    .every((o) => after.outers.some((x) => x.html === o.html));
  // A link paragraph: translated without ⚠, its original a (same href) kept, or the text alone when the tags never
  // matched (then counted in linkBlocksTextOnly).
  checks.linkBlocksPresent = linkBlocks.length >= 2;
  checks.linkBlocksTranslatedWithLinks = linkResults.every(
    (l) => l.translated && (l.kept || l.sentPlain),
  );
  // Editable elements: the Draft.js post box and the p in the contenteditable div are not sent and unchanged.
  checks.postBoxPresent = postBox.length === 1;
  checks.postBoxNotSent = postBox.every(({ b }) => !everSent(b));
  checks.postBoxUnchanged = postBox.every(({ b, a }) => kept(b, a));
  checks.editablePNotSent = !everSent(before.editableP);
  checks.editablePUnchanged = kept(before.editableP, after.editableP);
  checks.editablesUnchanged =
    before.editables.length === after.editables.length &&
    before.editables.every((h, i) => after.editables[i] === h);
  if (display === "bilingual")
    // The translation is added inside the article blocks, not in the post box.
    checks.bilingualInsertedInArticleOnly =
      articleBlocks.every(({ a }) => a?.inserted.length === 1) &&
      postBox.every(({ a }) => a?.inserted.length === 0);

  // Off: the DOM is as before and no mark is left.
  await clickToolbarButton();
  await sleep(1000);
  const off: Observed = await evaluate(cdp, page, OBSERVE);
  await screenshot("3-off");
  record.offMarks = off.marks;
  record.offBadge = await badge();
  const offDiffs = before.blocks
    .filter((b) => off.blocks[b.i]?.html !== b.html)
    .map((b) => ({
      i: b.i,
      before: b.html.slice(0, 300),
      off: off.blocks[b.i]?.html.slice(0, 300),
    }));
  record.offDiffs = offDiffs.slice(0, 5);
  checks.offRestoresDom = off.body === before.body;
  checks.offBadgeCleared = record.offBadge === "";
  await cdp.send("Target.closeTarget", { targetId });
}
