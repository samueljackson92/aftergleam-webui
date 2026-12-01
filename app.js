"use strict";

// ---------- Storage ----------

const KEYS = {
  papers: "ag.papers.v1",
  meta: "ag.meta.v1",
  prefs: "ag.prefs.v1",
  ui: "ag.ui.v2",
};

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    toast(`Could not save to browser storage: ${err.message}`);
  }
}

let papers = load(KEYS.papers, {}); // id -> { id, signals, saved, firstSeen, lastSeen, index }
let meta = load(KEYS.meta, {}); // id -> { title, abstract, authors, published, categories, source, failed }
let prefs = load(KEYS.prefs, null); // settings from the newest export
const ui = Object.assign(
  { search: "", sort: "added-desc", signals: [], match: "any", hideDisliked: true, sources: [] },
  load(KEYS.ui, {}),
);

// ---------- Signals ----------

const SIGNALS = [
  ["SAVED", "Saved"],
  ["LIKED", "Liked"],
  ["DISLIKED", "Disliked"],
  ["OPENED", "Opened"],
  ["DWELLED", "Dwelled"],
  ["READ_PAGES", "Read pages"],
  ["DOWNLOADED", "Downloaded"],
  ["SHARED", "Shared"],
];
const SIGNAL_LABEL = Object.fromEntries(SIGNALS);
const ENGAGEMENT_WEIGHT = {
  SAVED: 4, LIKED: 3, SHARED: 3, DOWNLOADED: 2, READ_PAGES: 2, DWELLED: 1, OPENED: 1, DISLIKED: -3,
};

function signalsOf(p) {
  const s = new Set(p.signals || []);
  if (p.saved) s.add("SAVED");
  return s;
}

// ---------- IDs and sources ----------

const isDoi = (id) => /^10\.\d{4,}\//.test(id);
const arxivBase = (id) => id.replace(/v\d+$/, "");

const DOI_PREFIX_SOURCE = {
  "10.26434": "chemRxiv",
  "10.64898": "bioRxiv",
  "10.1101": "bioRxiv",
  "10.31234": "PsyArXiv",
  "10.20944": "Preprints.org",
  "10.21203": "Research Square",
};

function sourceOf(id) {
  if (meta[id]?.source) return meta[id].source;
  if (!isDoi(id)) return "arXiv";
  return DOI_PREFIX_SOURCE[id.split("/")[0]] || "Other DOI";
}

function linksFor(id) {
  if (isDoi(id)) return [["DOI", `https://doi.org/${id}`]];
  return [
    ["arXiv", `https://arxiv.org/abs/${id}`],
    ["PDF", `https://arxiv.org/pdf/${id}`],
  ];
}

// ---------- Import ----------

function importExport(data, fileName) {
  if (!data || !Array.isArray(data.reactions)) {
    throw new Error(`${fileName} does not look like an Aftergleam export (no "reactions" list).`);
  }
  const exported = Number(data.exported) || Date.now();
  let added = 0;
  let updated = 0;

  data.reactions.forEach((r, index) => {
    if (!r || typeof r.id !== "string") return;
    const id = r.id.trim();
    const existing = papers[id];
    const entry = { signals: Array.isArray(r.signals) ? r.signals : [], saved: !!r.saved };
    if (!existing) {
      papers[id] = { id, ...entry, firstSeen: exported, lastSeen: exported, index };
      added++;
    } else {
      if (exported < existing.firstSeen) {
        existing.firstSeen = exported;
        existing.index = index;
      }
      if (exported >= existing.lastSeen) {
        const before = JSON.stringify([...signalsOf(existing)].sort());
        Object.assign(existing, entry, { lastSeen: exported });
        if (JSON.stringify([...signalsOf(existing)].sort()) !== before) updated++;
      }
    }
  });

  if (!prefs || exported >= (prefs.exported || 0)) {
    const { reactions, ...rest } = data;
    prefs = { ...rest, exported, fileName };
  }

  save(KEYS.papers, papers);
  save(KEYS.prefs, prefs);
  return { added, updated, total: data.reactions.length };
}

async function handleFiles(files) {
  const results = [];
  for (const file of files) {
    try {
      const data = JSON.parse(await file.text());
      const r = importExport(data, file.name);
      results.push(`${file.name}: ${r.added} new, ${r.updated} changed`);
    } catch (err) {
      results.push(`${file.name}: ${err.message}`);
    }
  }
  toast(results.join(" · "));
  render();
  fetchMissingMeta();
}

// ---------- Metadata ----------

const stripTags = (s) =>
  (s || "")
    .replace(/<jats:title>\s*Abstract\s*<\/jats:title>/i, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// arXiv registers a DataCite DOI (10.48550/arXiv.<id>) for every paper. DataCite allows
// browser (CORS) requests; the arXiv API does not, so we read arXiv's record from DataCite.
async function fetchArxivFromDataCite(id) {
  const base = arxivBase(id);
  const json = await getJson(`https://api.datacite.org/dois/10.48550/arxiv.${encodeURIComponent(base).replace("%2F", "/")}`);
  const a = json.data.attributes;
  const dates = a.dates || [];
  const submitted = dates.find((d) => d.dateType === "Submitted")?.date;
  return {
    title: a.titles?.[0]?.title,
    abstract: a.descriptions?.find((d) => d.descriptionType === "Abstract")?.description,
    authors: (a.creators || []).map((c) =>
      c.givenName && c.familyName ? `${c.givenName} ${c.familyName}` : c.name,
    ),
    published: submitted || a.created || (a.publicationYear ? `${a.publicationYear}` : null),
    categories: (a.subjects || [])
      .filter((s) => s.subjectScheme === "arXiv")
      .map((s) => (s.subject.match(/\(([^)]+)\)\s*$/) || [, s.subject])[1]),
    source: "arXiv",
  };
}

async function fetchArxivFromHF(id) {
  const p = await getJson(`https://huggingface.co/api/papers/${encodeURIComponent(arxivBase(id))}`);
  return {
    title: p.title,
    abstract: p.summary,
    authors: (p.authors || []).map((a) => a.name),
    published: p.publishedAt,
    categories: [],
    source: "arXiv",
  };
}

async function fetchCrossref(doi) {
  const path = doi.split("/").map(encodeURIComponent).join("/");
  const { message: m } = await getJson(`https://api.crossref.org/works/${path}`);
  const parts = (m.posted || m.published || m.created)?.["date-parts"]?.[0];
  return {
    title: stripTags(m.title?.[0]),
    abstract: stripTags(m.abstract),
    authors: (m.author || []).map((a) => [a.given, a.family].filter(Boolean).join(" ") || a.name),
    published: parts ? parts.map((n, i) => (i ? String(n).padStart(2, "0") : n)).join("-") : null,
    categories: m.subject || [],
    source: m.institution?.[0]?.name || DOI_PREFIX_SOURCE[doi.split("/")[0]] || m.publisher || "Other DOI",
  };
}

async function fetchMeta(id) {
  if (isDoi(id)) return fetchCrossref(id);
  try {
    const m = await fetchArxivFromDataCite(id);
    if (m.title) return m;
    throw new Error("no title");
  } catch (err) {
    // New papers can take a few days to reach DataCite. Hugging Face covers many of them.
    return fetchArxivFromHF(id);
  }
}

let fetching = false;
const expanded = new Set(); // ids whose abstract is open; kept across re-renders

async function fetchMissingMeta({ retryFailed = false } = {}) {
  if (fetching) return;
  const queue = Object.keys(papers).filter((id) => !meta[id] || (retryFailed && meta[id].failed));
  if (!queue.length) return;
  fetching = true;

  // Fetch the papers that the user sees first.
  const order = new Map(currentView().map((p, i) => [p.id, i]));
  queue.sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));

  const total = queue.length;
  let done = 0;
  let failed = 0;
  const progress = document.getElementById("meta-progress");
  const tick = throttle(() => {
    save(KEYS.meta, meta);
    render();
  }, 400);

  async function worker() {
    while (queue.length) {
      const id = queue.shift();
      try {
        meta[id] = await fetchMeta(id);
      } catch (err) {
        meta[id] = { failed: true, error: String(err.message || err) };
        failed++;
      }
      done++;
      progress.textContent = `Fetching titles and abstracts… ${done}/${total}`;
      tick();
    }
  }

  await Promise.all(Array.from({ length: 4 }, worker));
  save(KEYS.meta, meta);
  fetching = false;
  progress.textContent = failed ? `${failed} papers have no metadata (use "Retry metadata")` : "";
  render();
}

// ---------- View ----------

function haystack(p) {
  const m = meta[p.id] || {};
  return [p.id, m.title, m.abstract, (m.authors || []).join(" "), (m.categories || []).join(" ")]
    .join(" \n ")
    .toLowerCase();
}

function engagement(p) {
  let n = 0;
  for (const s of signalsOf(p)) n += ENGAGEMENT_WEIGHT[s] || 0;
  return n;
}

function publishedTime(p) {
  const t = Date.parse(meta[p.id]?.published || "");
  return Number.isNaN(t) ? null : t;
}

// Aftergleam does not store a time per reaction. "Added" is the export time when the paper
// first appeared, then its position in that export (a later position counts as more recent).
const addedKey = (p) => p.firstSeen * 1e5 + p.index;

function compare(sort) {
  const nullsLast = (f, dir) => (a, b) => {
    const x = f(a);
    const y = f(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return dir * (x - y);
  };
  switch (sort) {
    case "added-asc": return (a, b) => addedKey(a) - addedKey(b);
    case "published-desc": return nullsLast(publishedTime, -1);
    case "published-asc": return nullsLast(publishedTime, 1);
    case "engagement-desc": return (a, b) => engagement(b) - engagement(a) || addedKey(b) - addedKey(a);
    case "title-asc":
      return (a, b) => (meta[a.id]?.title || "￿").localeCompare(meta[b.id]?.title || "￿");
    default: return (a, b) => addedKey(b) - addedKey(a);
  }
}

function baseFiltered({ ignoreSignals = false, ignoreSources = false } = {}) {
  const q = ui.search.trim().toLowerCase();
  const terms = q ? q.split(/\s+/) : [];
  return Object.values(papers).filter((p) => {
    const sig = signalsOf(p);
    if (ui.hideDisliked && sig.has("DISLIKED")) return false;
    if (!ignoreSignals && ui.signals.length) {
      const hit = ui.match === "all"
        ? ui.signals.every((s) => sig.has(s))
        : ui.signals.some((s) => sig.has(s));
      if (!hit) return false;
    }
    if (!ignoreSources && ui.sources.length && !ui.sources.includes(sourceOf(p.id))) return false;
    if (terms.length) {
      const h = haystack(p);
      if (!terms.every((t) => h.includes(t))) return false;
    }
    return true;
  });
}

function currentView() {
  return baseFiltered().sort(compare(ui.sort));
}

// ---------- Rendering ----------

const $ = (id) => document.getElementById(id);

function fmtDate(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function fmtAuthors(list) {
  if (!list?.length) return "";
  return list.length > 4 ? `${list.slice(0, 3).join(", ")} et al. (${list.length})` : list.join(", ");
}

function renderChips(container, items, selected, onToggle) {
  container.replaceChildren(
    ...items.map(([key, label, count]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.setAttribute("aria-pressed", String(selected.includes(key)));
      b.innerHTML = `<span></span><span class="n"></span>`;
      b.firstChild.textContent = label;
      b.lastChild.textContent = count;
      b.addEventListener("click", () => onToggle(key));
      return b;
    }),
  );
}

function toggleIn(list, key) {
  const i = list.indexOf(key);
  if (i === -1) list.push(key);
  else list.splice(i, 1);
}

function renderFilters() {
  const forSignals = baseFiltered({ ignoreSignals: true });
  const signalCounts = Object.fromEntries(SIGNALS.map(([k]) => [k, 0]));
  for (const p of forSignals) for (const s of signalsOf(p)) signalCounts[s] = (signalCounts[s] || 0) + 1;
  const signalItems = SIGNALS
    .filter(([k]) => signalCounts[k] || ui.signals.includes(k))
    .map(([k, label]) => [k, label, signalCounts[k]]);
  renderChips($("signal-filters"), signalItems, ui.signals, (k) => {
    toggleIn(ui.signals, k);
    persistUi();
    render();
  });

  const forSources = baseFiltered({ ignoreSources: true });
  const sourceCounts = {};
  for (const p of forSources) {
    const s = sourceOf(p.id);
    sourceCounts[s] = (sourceCounts[s] || 0) + 1;
  }
  const sourceItems = Object.entries(sourceCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([s, n]) => [s, s, n]);
  renderChips($("source-filters"), sourceItems, ui.sources, (k) => {
    toggleIn(ui.sources, k);
    persistUi();
    render();
  });
}

function renderPrefs() {
  const section = $("prefs-section");
  if (!prefs) {
    section.hidden = true;
    $("export-info").textContent = "";
    return;
  }
  section.hidden = false;
  $("export-info").textContent =
    `${Object.keys(papers).length} papers · newest export ${fmtDate(prefs.exported)}`;
  const dl = document.createElement("dl");
  const add = (label, value) => {
    if (value == null || value === "" || (Array.isArray(value) && !value.length)) return;
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = Array.isArray(value) ? value.join(", ") : String(value);
    dl.append(dt, dd);
  };
  const pct = (x) => (typeof x === "number" ? `${Math.round(x * 100)}%` : null);
  add("Categories", prefs.categories);
  add("Keywords", prefs.keywords);
  add("Keyword alerts", prefs.keywordAlerts);
  add("Digest size", prefs.digestSize);
  add("Quality weight", pct(prefs.qualityWeight));
  add("Exploration rate", pct(prefs.explorationRate));
  add("Diversity", pct(prefs.diversity));
  $("prefs").replaceChildren(dl);
}

function renderCard(tpl, p) {
  const node = tpl.content.firstElementChild.cloneNode(true);
  const m = meta[p.id];
  const links = linksFor(p.id);

  const title = node.querySelector(".title");
  title.href = links[0][1];
  if (m?.title) {
    title.textContent = m.title;
  } else {
    title.textContent = m?.failed ? `${p.id} (no metadata found)` : `${p.id} — loading…`;
    title.classList.add("pending");
  }

  const sig = signalsOf(p);
  node.querySelector(".badges").replaceChildren(
    ...SIGNALS.filter(([k]) => sig.has(k)).map(([k, label]) => {
      const b = document.createElement("span");
      b.className = `badge ${k}`;
      b.textContent = label;
      return b;
    }),
  );

  const bits = [fmtAuthors(m?.authors), m?.published ? fmtDate(m.published) : ""].filter(Boolean);
  node.querySelector(".byline").textContent = bits.join(" · ");

  const abs = node.querySelector(".abstract");
  abs.textContent = m?.abstract || "";
  abs.title = "Click to expand or collapse";
  abs.classList.toggle("open", expanded.has(p.id));
  abs.addEventListener("click", () => {
    if (abs.classList.toggle("open")) expanded.add(p.id);
    else expanded.delete(p.id);
  });

  node.querySelector(".id-tag").textContent = p.id;
  node.querySelector(".cats").textContent = (m?.categories || []).slice(0, 4).join(" · ");
  node.querySelector(".links").replaceChildren(
    ...links.map(([label, href]) => {
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = label;
      return a;
    }),
  );
  return node;
}

function render() {
  const total = Object.keys(papers).length;
  $("empty").hidden = total > 0;
  renderPrefs();
  renderFilters();

  const view = currentView();
  $("result-count").textContent = total ? `${view.length} of ${total} papers` : "";
  const tpl = $("card-tpl");
  $("list").replaceChildren(...view.map((p) => renderCard(tpl, p)));
}

// ---------- Helpers ----------

function persistUi() {
  save(KEYS.ui, ui);
}

function throttle(fn, ms) {
  let timer = null;
  return () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      fn();
    }, ms);
  };
}

let toastTimer;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 5000);
}

// ---------- Wiring ----------

function init() {
  $("search").value = ui.search;
  $("sort").value = ui.sort;
  $("hide-disliked").checked = ui.hideDisliked;
  document.querySelector(`input[name="match"][value="${ui.match}"]`).checked = true;

  const onSearch = throttle(() => {
    ui.search = $("search").value;
    persistUi();
    render();
  }, 150);
  $("search").addEventListener("input", onSearch);
  $("sort").addEventListener("change", (e) => {
    ui.sort = e.target.value;
    persistUi();
    render();
  });
  $("hide-disliked").addEventListener("change", (e) => {
    ui.hideDisliked = e.target.checked;
    persistUi();
    render();
  });
  document.querySelectorAll('input[name="match"]').forEach((r) =>
    r.addEventListener("change", (e) => {
      ui.match = e.target.value;
      persistUi();
      render();
    }),
  );

  $("file-input").addEventListener("change", (e) => {
    handleFiles([...e.target.files]);
    e.target.value = "";
  });
  const info = $("info-dialog");
  $("info-open").addEventListener("click", () => info.showModal());
  info.addEventListener("click", (e) => {
    if (e.target === info) info.close(); // click on the backdrop
  });
  $("refresh-meta").addEventListener("click", () => fetchMissingMeta({ retryFailed: true }));
  $("clear-all").addEventListener("click", () => {
    if (!confirm("Remove all loaded exports and cached metadata from this browser?")) return;
    papers = {};
    meta = {};
    prefs = null;
    Object.values(KEYS).forEach((k) => localStorage.removeItem(k));
    render();
  });

  // Drag and drop anywhere on the page.
  let depth = 0;
  const overlay = $("drop-overlay");
  window.addEventListener("dragenter", (e) => {
    if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
    depth++;
    overlay.hidden = false;
  });
  window.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (!depth) overlay.hidden = true;
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) handleFiles(files);
  });

  render();
  fetchMissingMeta();
}

init();
