// Shared helpers for the public Redlib instance list.
// This file is identical in firefox/ and chrome/.
//
// Data sources (both served with CORS enabled, so no host permission is needed):
//   instances.json - verified instances with version/cloudflare/description
//   instances.txt  - full candidate list (CSV: url,country,cloudflare,description)
//
// Probing uses cross-origin `no-cors` requests. Those reveal only whether the
// server responded; HTTP status codes are unreadable without broad host
// permissions, so the UI must not present this as instance "health".

const RedlibInstances = (() => {
  const JSON_URL = "https://raw.githubusercontent.com/redlib-org/redlib-instances/main/instances.json";
  const TXT_URL = "https://raw.githubusercontent.com/redlib-org/redlib-instances/main/instances.txt";
  const CACHE_KEY = "instancesCache";
  const CUSTOM_KEY = "customInstances";

  const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  const FETCH_TIMEOUT_MS = 10000;
  const PROBE_TTL_MS = 10 * 60 * 1000;
  const PROBE_TIMEOUT_MS = 5000;
  const PROBE_CONCURRENCY = 5;

  const probeCache = new Map();

  function extensionApi() {
    if (typeof browser !== "undefined" && browser?.storage) return browser;
    if (typeof chrome !== "undefined" && chrome?.storage) return chrome;
    throw new Error("Extension storage API is unavailable");
  }

  // Returns a normalized https origin, or null for anything we must not use
  // (onion/I2P hosts, http-only entries, invalid URLs).
  function normalizeUrl(raw) {
    if (typeof raw !== "string") return null;
    try {
      const url = new URL(raw.trim());
      if (url.protocol !== "https:") return null;
      if (url.hostname.endsWith(".onion") || url.hostname.endsWith(".i2p")) return null;
      return url.origin;
    } catch {
      return null;
    }
  }

  // Like normalizeUrl but keeps a path prefix (some instances are hosted under
  // a subpath). Query strings and fragments are not valid base URLs.
  function normalizeCustomUrl(raw) {
    if (typeof raw !== "string") return null;
    try {
      const url = new URL(raw.trim());
      if (url.protocol !== "https:") return null;
      if (url.hostname.endsWith(".onion") || url.hostname.endsWith(".i2p")) return null;
      return url.origin + url.pathname.replace(/\/+$/, "");
    } catch {
      return null;
    }
  }

  function parseCsvLine(line) {
    const fields = [];
    let value = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') {
            value += '"';
            i++;
          } else {
            quoted = false;
          }
        } else {
          value += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ",") {
        fields.push(value);
        value = "";
      } else {
        value += ch;
      }
    }
    fields.push(value);
    return fields;
  }

  const isBoolean = value => value === "true" || value === "false";
  const isCountry = value => /^[A-Za-z]{2}$/.test(value);

  function parseTxt(text) {
    const entries = new Map();
    const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;

      const cols = parseCsvLine(line).map(field => field.trim());
      if (cols.length < 3) continue;

      let [url, country, cloudflare] = cols;
      // A couple of upstream rows have country/cloudflare swapped.
      if (isBoolean(country) && isCountry(cloudflare)) {
        [country, cloudflare] = [cloudflare, country];
      } else if (!isCountry(country) || !isBoolean(cloudflare)) {
        continue;
      }

      const origin = normalizeUrl(url);
      if (!origin) continue;

      entries.set(origin, {
        url: origin,
        country: country.toUpperCase(),
        cloudflare: cloudflare === "true",
        description: cols.slice(3).join(", ").slice(0, 200)
      });
    }

    return entries;
  }

  function parseJson(text) {
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.instances)) {
      throw new Error("Unexpected instances.json format");
    }

    const entries = new Map();
    for (const item of data.instances) {
      if (!item || typeof item !== "object") continue;
      // Onion entries use an "onion" key instead of "url" and are skipped.
      const origin = normalizeUrl(item.url);
      if (!origin) continue;

      entries.set(origin, {
        url: origin,
        country: isCountry(item.country || "") ? item.country.toUpperCase() : "",
        version: typeof item.version === "string" ? item.version.slice(0, 32) : "",
        cloudflare: item.cloudflare === true,
        description: typeof item.description === "string" ? item.description.slice(0, 200) : ""
      });
    }

    return {
      updated: typeof data.updated === "string" ? data.updated : "",
      entries
    };
  }

  function mergeInstances({ json, txt }) {
    const verifiedEntries = json?.entries ?? new Map();
    const txtEntries = txt ?? new Map();
    const verified = [];
    const other = [];

    for (const [origin, meta] of verifiedEntries) {
      const fromTxt = txtEntries.get(origin);
      verified.push({
        url: origin,
        country: meta.country || fromTxt?.country || "",
        version: meta.version || "",
        cloudflare: meta.cloudflare || Boolean(fromTxt?.cloudflare),
        description: meta.description || fromTxt?.description || ""
      });
    }

    for (const [origin, meta] of txtEntries) {
      if (verifiedEntries.has(origin)) continue;
      other.push({ ...meta, version: "" });
    }

    other.sort((a, b) => a.url.localeCompare(b.url));

    return {
      updated: json?.updated || "",
      verified,
      other
    };
  }

  async function fetchText(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchList() {
    const [jsonResult, txtResult] = await Promise.allSettled([
      fetchText(JSON_URL),
      fetchText(TXT_URL)
    ]);

    let json = null;
    let txt = null;

    if (jsonResult.status === "fulfilled") {
      try {
        json = parseJson(jsonResult.value);
      } catch (err) {
        console.warn("Could not parse instances.json:", err);
      }
    }
    if (txtResult.status === "fulfilled") {
      try {
        txt = parseTxt(txtResult.value);
      } catch (err) {
        console.warn("Could not parse instances.txt:", err);
      }
    }

    if (!json && !txt) throw new Error("Could not load the instance list");

    const merged = mergeInstances({ json, txt });
    if (!merged.verified.length && !merged.other.length) {
      throw new Error("Instance list is empty");
    }
    return merged;
  }

  async function loadCached() {
    try {
      const data = await extensionApi().storage.local.get(CACHE_KEY);
      const cache = data?.[CACHE_KEY];
      if (!cache || !Array.isArray(cache.verified) || !Array.isArray(cache.other)) {
        return null;
      }
      return cache;
    } catch (err) {
      console.warn("Could not read the instance cache:", err);
      return null;
    }
  }

  async function writeCache(cache) {
    try {
      await extensionApi().storage.local.set({ [CACHE_KEY]: cache });
    } catch (err) {
      console.warn("Could not cache the instance list:", err);
    }
  }

  async function load({ force = false } = {}) {
    const cache = await loadCached();
    const fresh = cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS;

    if (cache && fresh && !force) {
      return { ...cache, source: "cache" };
    }

    try {
      const merged = await fetchList();
      const next = { ...merged, fetchedAt: Date.now() };
      await writeCache(next);
      return { ...next, source: "network" };
    } catch (err) {
      if (cache) return { ...cache, source: "stale-cache", error: err };
      return {
        verified: [],
        other: [],
        updated: "",
        fetchedAt: 0,
        source: "fallback",
        error: err
      };
    }
  }

  async function getCustom() {
    try {
      const data = await extensionApi().storage.local.get(CUSTOM_KEY);
      const list = data?.[CUSTOM_KEY];
      if (!Array.isArray(list)) return [];
      const urls = list.map(normalizeCustomUrl).filter(Boolean);
      return [...new Set(urls)];
    } catch {
      return [];
    }
  }

  async function addCustom(url) {
    const normalized = normalizeCustomUrl(url);
    const list = await getCustom();
    if (!normalized || list.includes(normalized)) return list;
    list.push(normalized);
    await extensionApi().storage.local.set({ [CUSTOM_KEY]: list });
    return list;
  }

  async function removeCustom(url) {
    const normalized = normalizeCustomUrl(url);
    const list = (await getCustom()).filter(item => item !== normalized);
    await extensionApi().storage.local.set({ [CUSTOM_KEY]: list });
    return list;
  }

  // Coarse reachability probe. Resolves for any HTTP response (including
  // 403/429), rejects only on timeout, DNS, TLS or network failure.
  function probeAll(urls, onResult) {
    const queue = [...new Set(urls)];
    const controllers = new Set();
    let cancelled = false;

    const report = (url, result) => {
      if (!cancelled) onResult(url, result);
    };

    const worker = async () => {
      while (!cancelled && queue.length > 0) {
        const url = queue.shift();

        const cached = probeCache.get(url);
        if (cached && Date.now() - cached.at < PROBE_TTL_MS) {
          report(url, { ok: cached.ok, ms: cached.ms, cached: true });
          continue;
        }

        report(url, { checking: true });

        const controller = new AbortController();
        controllers.add(controller);
        const started = Date.now();
        const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
        let result;

        try {
          await fetch(url, {
            mode: "no-cors",
            cache: "no-store",
            signal: controller.signal
          });
          result = { ok: true, ms: Date.now() - started };
        } catch {
          result = { ok: false, ms: null };
        } finally {
          clearTimeout(timer);
          controllers.delete(controller);
        }

        if (cancelled) return;

        probeCache.set(url, { ...result, at: Date.now() });
        report(url, result);
      }
    };

    const workers = Array.from(
      { length: Math.min(PROBE_CONCURRENCY, queue.length) },
      worker
    );

    return {
      cancel() {
        cancelled = true;
        for (const controller of controllers) controller.abort();
      },
      done: Promise.all(workers)
    };
  }

  return {
    load,
    loadCached,
    probeAll,
    getCustom,
    addCustom,
    removeCustom,
    // Exposed for tests and for the options page.
    normalizeUrl,
    normalizeCustomUrl,
    parseTxt,
    parseJson,
    mergeInstances
  };
})();
