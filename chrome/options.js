const DEFAULT_SETTINGS = {
  enabled: true,
  baseUrl: "https://safereddit.com",
  mode: "path-preserve",
  instanceMode: "listed",
  listedUrl: "",
  customUrl: ""
};

const $ = id => document.getElementById(id);

const api = typeof browser !== "undefined" && browser?.storage ? browser : chrome;

let instanceMode = "listed";
let modeExplicit = false;
let storedBaseUrl = DEFAULT_SETTINGS.baseUrl;
let listedSelection = DEFAULT_SETTINGS.baseUrl;
let savedCustomUrl = "";
let entries = [];
let optionEls = new Map();
let customInstances = [];
let entriesLoaded = false;
let listMeta = { source: "fallback", updated: "" };
let menuOpen = false;
let probeHandle = null;

// Update status message
function updateStatus(enabled) {
  const status = $("status");
  if (enabled) {
    status.textContent = "✓ Redirects are enabled";
    status.className = "status enabled";
  } else {
    status.textContent = "✗ Redirects are disabled";
    status.className = "status";
  }
}

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function detailText(entry) {
  if (!entry) return "Not in the list";
  const parts = [];
  if (entry.country) parts.push(entry.country);
  if (entry.version) parts.push(entry.version);
  if (entry.cloudflare) parts.push("Cloudflare");
  if (entry.description) parts.push(truncate(entry.description, 48));
  return parts.join(" · ") || "No details";
}

function entryFor(url) {
  return entries.find(entry => entry.url === url) || null;
}

function formatUpdated(value) {
  if (!value) return "";
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  return `Updated ${date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC"
  })}`;
}

function setMeta(text) {
  $("instanceMeta").textContent = text;
}

function setAlert(text) {
  const alert = $("instanceAlert");
  if (!text) {
    alert.hidden = true;
    alert.textContent = "";
    return;
  }
  alert.hidden = false;
  alert.textContent = text;
}

function updateMeta() {
  const verified = entries.filter(entry => entry.group === "verified").length;
  const other = entries.filter(entry => entry.group === "other").length;
  const updated = formatUpdated(listMeta.updated);

  if (listMeta.source === "network") {
    setMeta([updated, `${verified} verified`, `${other} other`].filter(Boolean).join(" · "));
  } else if (listMeta.source === "cache" || listMeta.source === "stale-cache") {
    setMeta(
      [listMeta.source === "stale-cache" ? "Cached list (refresh failed)" : "Cached list", updated]
        .filter(Boolean)
        .join(" · ")
    );
  } else {
    setMeta("Instance list unavailable");
  }
}

function renderCurrent() {
  const entry = entryFor(listedSelection);
  $("currentUrl").textContent = listedSelection;
  $("currentDetails").textContent = entry
    ? detailText(entry)
    : listedSelection === DEFAULT_SETTINGS.baseUrl
      ? "Default instance"
      : "Not in the list";
}

function renderOption(entry) {
  const li = document.createElement("li");
  li.className = "picker-option";
  li.setAttribute("role", "option");
  li.tabIndex = -1;
  li.dataset.url = entry.url;

  const selected = entry.url === listedSelection;
  li.setAttribute("aria-selected", selected ? "true" : "false");
  if (selected) li.classList.add("selected");

  const probe = document.createElement("span");
  probe.className = "probe";
  probe.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 3; i++) {
    const bar = document.createElement("span");
    bar.className = "bar";
    probe.append(bar);
  }

  const text = document.createElement("span");
  text.className = "option-text";

  const urlSpan = document.createElement("span");
  urlSpan.className = "instance-url";
  urlSpan.textContent = entry.url;

  const detailSpan = document.createElement("span");
  detailSpan.className = "instance-details";
  detailSpan.textContent = detailText(entry);
  if (entry.description) detailSpan.title = entry.description;

  text.append(urlSpan, detailSpan);

  const probeText = document.createElement("span");
  probeText.className = "sr-only probe-text";

  li.append(probe, text, probeText);
  li.addEventListener("click", () => selectOption(entry.url));
  li.addEventListener("keydown", onOptionKeydown);

  optionEls.set(entry.url, li);
  return li;
}

function renderList() {
  const list = $("instanceList");
  list.textContent = "";
  optionEls = new Map();

  const groups = [
    ["Verified", entries.filter(entry => entry.group === "verified")],
    ["Other instances", entries.filter(entry => entry.group === "other")]
  ];

  for (const [label, groupEntries] of groups) {
    if (!groupEntries.length) continue;

    const header = document.createElement("li");
    header.className = "picker-group";
    header.setAttribute("role", "presentation");
    header.textContent = label;
    list.append(header);

    for (const entry of groupEntries) {
      list.append(renderOption(entry));
    }
  }

  if (!optionEls.size) {
    const empty = document.createElement("li");
    empty.className = "picker-empty";
    empty.setAttribute("role", "presentation");
    empty.textContent = entriesLoaded
      ? "No instances available in the list."
      : "Loading instances…";
    list.append(empty);
  }
}

function renderSavedCustom() {
  const container = $("savedCustom");
  container.textContent = "";

  if (!customInstances.length) {
    const empty = document.createElement("div");
    empty.className = "saved-custom-title";
    empty.textContent = "No saved custom instances yet.";
    container.append(empty);
    return;
  }

  const title = document.createElement("div");
  title.className = "saved-custom-title";
  title.textContent = "Saved custom instances";
  container.append(title);

  for (const url of customInstances) {
    const row = document.createElement("div");
    row.className = "saved-custom-row";

    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "pick-custom";
    pick.textContent = url;
    pick.title = `Use ${url}`;
    pick.addEventListener("click", () => {
      // Explicit action: only this fills the custom field.
      $("customUrl").value = url;
      clearUrlError();
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-custom";
    remove.textContent = "×";
    remove.title = `Remove ${url}`;
    remove.setAttribute("aria-label", `Remove ${url}`);
    remove.addEventListener("click", async () => {
      customInstances = await RedlibInstances.removeCustom(url);
      renderSavedCustom();
    });

    row.append(pick, remove);
    container.append(row);
  }
}

function selectOption(url) {
  listedSelection = url;
  renderList();
  renderCurrent();
  closeMenu(true);
}

function optionNodes() {
  return Array.from($("instanceList").querySelectorAll(".picker-option"));
}

function moveFocus(delta) {
  const nodes = optionNodes();
  if (!nodes.length) return;
  const index = nodes.indexOf(document.activeElement);
  const nextIndex = index === -1
    ? 0
    : Math.max(0, Math.min(nodes.length - 1, index + delta));
  nodes[nextIndex].focus();
}

function onOptionKeydown(event) {
  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      moveFocus(1);
      break;
    case "ArrowUp":
      event.preventDefault();
      moveFocus(-1);
      break;
    case "Home":
      event.preventDefault();
      optionNodes()[0]?.focus();
      break;
    case "End": {
      event.preventDefault();
      const nodes = optionNodes();
      nodes[nodes.length - 1]?.focus();
      break;
    }
    case "Enter":
    case " ":
      event.preventDefault();
      if (event.currentTarget.dataset.url) selectOption(event.currentTarget.dataset.url);
      break;
    case "Escape":
      event.preventDefault();
      closeMenu(true);
      break;
    default:
      break;
  }
}

function onDocumentPointerDown(event) {
  if (!$("instancePicker").contains(event.target)) closeMenu(false);
}

function onDocumentKeydown(event) {
  if (event.key === "Escape") {
    closeMenu(true);
  } else if (event.key === "Tab") {
    closeMenu(false);
  }
}

function startProbing() {
  if (probeHandle) probeHandle.cancel();
  const urls = Array.from(optionEls.keys());
  if (!urls.length) return;

  probeHandle = RedlibInstances.probeAll(urls, (url, result) => {
    const option = optionEls.get(url);
    if (option) applyProbe(option, result);
  });
}

function applyProbe(option, result) {
  const probe = option.querySelector(".probe");
  const probeText = option.querySelector(".probe-text");
  if (!probe || !probeText) return;

  probe.classList.remove("checking", "ok", "fail");
  probe.removeAttribute("data-tier");

  if (result.checking) {
    probe.classList.add("checking");
    probeText.textContent = "Checking";
    return;
  }

  if (result.ok) {
    probe.classList.add("ok");
    probe.dataset.tier = result.ms <= 500 ? "3" : result.ms <= 1500 ? "2" : "1";
    probeText.textContent = `Responded in ${result.ms} ms`;
  } else {
    probe.classList.add("fail");
    probeText.textContent = "No response";
  }
}

function openMenu() {
  if (menuOpen) return;
  menuOpen = true;
  $("instancePanel").hidden = false;
  $("instanceButton").setAttribute("aria-expanded", "true");
  renderList();

  const selected = optionEls.get(listedSelection) || optionNodes()[0];
  if (selected) selected.focus();

  startProbing();
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
  document.addEventListener("keydown", onDocumentKeydown, true);
}

function closeMenu(returnFocus) {
  if (!menuOpen) return;
  menuOpen = false;
  $("instancePanel").hidden = true;
  $("instanceButton").setAttribute("aria-expanded", "false");

  if (probeHandle) {
    probeHandle.cancel();
    probeHandle = null;
  }

  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  document.removeEventListener("keydown", onDocumentKeydown, true);

  if (returnFocus) $("instanceButton").focus();
}

function setModeUI() {
  const custom = instanceMode === "custom";

  $("modeListed").checked = !custom;
  $("modeCustom").checked = custom;

  $("instanceButton").disabled = custom;
  $("listedBody").classList.toggle("is-disabled", custom);

  $("customField").classList.toggle("is-disabled", !custom);
  $("customUrl").disabled = !custom;
  $("savedCustom").hidden = !custom;

  if (custom) closeMenu(false);
  renderSavedCustom();
}

function changeMode(mode) {
  if (mode === instanceMode) return;

  instanceMode = mode;

  if (mode === "custom") {
    // Never overwrite text the user already typed.
    if (!$("customUrl").value.trim()) {
      $("customUrl").value = savedCustomUrl || customInstances[0] || "";
    }
  } else {
    clearUrlError();
    if (!entryFor(listedSelection) && entries.length) {
      listedSelection = entries[0].url;
    }
    renderList();
    renderCurrent();
  }

  setModeUI();
}

function applyList(list) {
  const verified = Array.isArray(list.verified) ? list.verified : [];
  const other = Array.isArray(list.other) ? list.other : [];

  entries = [
    ...verified.map(entry => ({ ...entry, group: "verified" })),
    ...other.map(entry => ({ ...entry, group: "other" }))
  ];
  listMeta = { source: list.source || "cache", updated: list.updated || "" };
  entriesLoaded = list.source !== "fallback";

  if (!modeExplicit) {
    const storedListed = entries.some(entry => entry.url === storedBaseUrl);
    if (storedListed) {
      instanceMode = "listed";
      listedSelection = storedBaseUrl;
    } else if (storedBaseUrl === DEFAULT_SETTINGS.baseUrl) {
      instanceMode = "listed";
      listedSelection = entries[0]?.url || storedBaseUrl;
    } else {
      instanceMode = "custom";
      if (!savedCustomUrl) savedCustomUrl = storedBaseUrl;
      if (!$("customUrl").value.trim()) $("customUrl").value = storedBaseUrl;
    }
    modeExplicit = true;
  }

  if (instanceMode === "listed") {
    const listed = entryFor(listedSelection);
    if (!listed && entries.length > 0 && listedSelection === DEFAULT_SETTINGS.baseUrl) {
      // The built-in default is no longer listed: use the top entry instead.
      listedSelection = entries[0].url;
      api.storage.local.set({ baseUrl: listedSelection });
      setAlert(`The default instance is no longer listed, so ${listedSelection} was selected.`);
    } else if (!listed && entries.length > 0) {
      setAlert(`${listedSelection} is not in the current list.`);
    } else {
      setAlert("");
    }
  } else if (list.source === "fallback") {
    setAlert("Couldn't load the instance list. Your saved instance is still in use.");
  } else {
    setAlert("");
  }

  renderList();
  renderCurrent();
  renderSavedCustom();
  setModeUI();
  updateMeta();
}

async function loadSettings() {
  const data = await api.storage.local.get(DEFAULT_SETTINGS);
  $("enabled").checked = data.enabled;

  storedBaseUrl = data.baseUrl || DEFAULT_SETTINGS.baseUrl;
  modeExplicit = data.instanceMode === "listed" || data.instanceMode === "custom";
  instanceMode = data.instanceMode === "custom" ? "custom" : "listed";
  savedCustomUrl = data.customUrl || "";
  listedSelection = data.listedUrl ||
    (instanceMode === "listed" ? storedBaseUrl : DEFAULT_SETTINGS.baseUrl);

  $("customUrl").value = savedCustomUrl ||
    (instanceMode === "custom" ? storedBaseUrl : "");

  const mode = $("mode");
  if (mode) mode.value = data.mode || DEFAULT_SETTINGS.mode;

  updateStatus(data.enabled);
  setModeUI();
}

async function loadInstances() {
  const cached = await RedlibInstances.loadCached();
  if (cached) {
    applyList({ ...cached, source: "cache" });
  } else {
    setMeta("Loading instances…");
    renderList();
  }

  const result = await RedlibInstances.load();
  applyList(result);
}

async function refreshInstances() {
  const button = $("instanceRefresh");
  const original = button.textContent;
  button.textContent = "Refreshing…";
  button.disabled = true;
  try {
    const result = await RedlibInstances.load({ force: true });
    applyList(result);
    if (menuOpen) startProbing();
  } finally {
    button.textContent = original;
    button.disabled = false;
  }
}

// Save settings to storage
async function save() {
  const urlError = $("urlError");
  const saveBtn = $("save");
  let baseUrl;

  if (instanceMode === "custom") {
    const rawUrl = $("customUrl").value.trim();

    if (!rawUrl) {
      urlError.textContent = "URL cannot be empty";
      urlError.classList.add("show");
      return;
    }

    baseUrl = RedlibInstances.normalizeCustomUrl(rawUrl);
    if (!baseUrl) {
      urlError.textContent = "Please enter a valid HTTPS URL";
      urlError.classList.add("show");
      return;
    }

    urlError.classList.remove("show");
    $("customUrl").value = baseUrl;
    savedCustomUrl = baseUrl;
  } else {
    const selected = entryFor(listedSelection);
    if (selected) {
      baseUrl = selected.url;
    } else if (!entriesLoaded && listedSelection) {
      // List failed to load: keep using the saved instance.
      baseUrl = listedSelection;
    } else {
      setAlert("Choose an instance from the list before saving.");
      return;
    }
  }

  const mode = $("mode");
  const data = {
    enabled: $("enabled").checked,
    baseUrl,
    instanceMode,
    listedUrl: instanceMode === "listed" ? baseUrl : listedSelection,
    customUrl: savedCustomUrl || "",
    mode: mode ? mode.value : DEFAULT_SETTINGS.mode
  };

  try {
    await api.storage.local.set(data);

    if (instanceMode === "custom") {
      customInstances = await RedlibInstances.addCustom(baseUrl);
    } else {
      listedSelection = baseUrl;
    }

    renderList();
    renderCurrent();
    renderSavedCustom();

    // Visual feedback
    saveBtn.textContent = "✓ Saved!";
    saveBtn.classList.add("saved");
    updateStatus(data.enabled);

    setTimeout(() => {
      saveBtn.textContent = "Save";
      saveBtn.classList.remove("saved");
    }, 1500);
  } catch (err) {
    console.error("Failed to save settings:", err);
    saveBtn.textContent = "Error saving";
    setTimeout(() => {
      saveBtn.textContent = "Save";
    }, 1500);
  }
}

// Reset to default settings
async function reset() {
  if (!confirm("Reset all settings to defaults?")) {
    return;
  }

  try {
    await api.storage.local.set(DEFAULT_SETTINGS);
    await loadSettings();
    customInstances = await RedlibInstances.getCustom();
    renderList();
    renderCurrent();
    renderSavedCustom();
    setModeUI();

    const resetBtn = $("reset");
    resetBtn.textContent = "✓ Reset!";
    setTimeout(() => {
      resetBtn.textContent = "Reset to defaults";
    }, 1500);
  } catch (err) {
    console.error("Failed to reset settings:", err);
  }
}

// Clear URL error when user starts typing
function clearUrlError() {
  $("urlError").classList.remove("show");
}

// Initialize
document.addEventListener("DOMContentLoaded", async () => {
  try {
    await loadSettings();
    customInstances = await RedlibInstances.getCustom();
    renderSavedCustom();
    renderCurrent();
    renderList();
    setModeUI();

    $("modeListed").addEventListener("change", () => changeMode("listed"));
    $("modeCustom").addEventListener("change", () => changeMode("custom"));

    $("instanceButton").addEventListener("click", () => {
      if (menuOpen) closeMenu(false);
      else openMenu();
    });

    $("instanceButton").addEventListener("keydown", event => {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        openMenu();
      }
    });

    $("instanceRefresh").addEventListener("click", refreshInstances);
    $("save").addEventListener("click", save);
    $("reset").addEventListener("click", reset);
    $("enabled").addEventListener("change", () => {
      updateStatus($("enabled").checked);
    });
    $("customUrl").addEventListener("input", clearUrlError);

    // Allow Enter key to save
    $("customUrl").addEventListener("keypress", event => {
      if (event.key === "Enter" && instanceMode === "custom") save();
    });

    loadInstances().catch(err => {
      console.error("Failed to load instances:", err);
      applyList({ verified: [], other: [], updated: "", source: "fallback" });
    });
  } catch (err) {
    console.error("Failed to initialize options:", err);
    $("status").textContent = "Error loading settings";
    $("status").className = "status";
  }
});
