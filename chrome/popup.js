const DEFAULT_SETTINGS = {
  enabled: true,
  baseUrl: "https://safereddit.com",
  mode: "path-preserve",
  instanceMode: "listed",
  listedUrl: "",
  customUrl: ""
};

const api = typeof browser !== "undefined" && browser?.storage ? browser : chrome;
const $ = id => document.getElementById(id);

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

function findEntry(cache, url) {
  if (!cache) return null;
  const all = [...(cache.verified || []), ...(cache.other || [])];
  return all.find(entry => entry.url === url) || null;
}

function detailText(entry) {
  if (!entry) return "";
  const parts = [];
  if (entry.country) parts.push(entry.country);
  if (entry.version) parts.push(entry.version);
  if (entry.cloudflare) parts.push("Cloudflare");
  return parts.join(" · ");
}

function sourceLabel(data, entry) {
  if (data.instanceMode === "custom") return "Custom URL";
  if (data.instanceMode === "listed") return "Public instance";
  return entry || data.baseUrl === DEFAULT_SETTINGS.baseUrl
    ? "Public instance"
    : "Custom URL";
}

async function load() {
  try {
    const data = await api.storage.local.get(DEFAULT_SETTINGS);
    const stored = await api.storage.local.get("instancesCache");
    const cache = stored?.instancesCache;
    const entry = findEntry(cache, data.baseUrl);
    const fallbackDetails = data.baseUrl === DEFAULT_SETTINGS.baseUrl
      ? "Default instance"
      : "Saved instance";

    $("enabled").checked = data.enabled;
    $("currentSource").textContent = sourceLabel(data, entry);
    $("currentUrl").textContent = data.baseUrl;
    $("currentDetails").textContent = entry
      ? detailText(entry) || "No details"
      : data.instanceMode === "custom"
        ? "Saved custom instance"
        : cache
          ? "Not in the current list"
          : fallbackDetails;

    updateStatus(data.enabled);
  } catch (err) {
    console.error("Failed to load popup settings:", err);
    $("status").textContent = "Couldn't load settings";
    $("status").className = "status";
  }
}

document.addEventListener("DOMContentLoaded", () => {
  $("enabled").addEventListener("change", async () => {
    const enabled = $("enabled").checked;
    updateStatus(enabled);
    try {
      await api.storage.local.set({ enabled });
    } catch (err) {
      console.error("Failed to save setting:", err);
      $("enabled").checked = !enabled;
      updateStatus(!enabled);
    }
  });

  $("openSettings").addEventListener("click", () => {
    api.runtime.openOptionsPage();
    window.close();
  });

  load();
});
