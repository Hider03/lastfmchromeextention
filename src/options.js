const DEFAULT_SETTINGS = {
  lidarrUrl: "",
  apiKey: "",
  rootFolderPath: "",
  qualityProfileId: "",
  metadataProfileId: "",
  searchForNewAlbum: true
};

const form = document.getElementById("settings-form");
const statusEl = document.getElementById("status");

document.addEventListener("DOMContentLoaded", restoreSettings);
form.addEventListener("submit", saveSettings);
document.getElementById("test-connection").addEventListener("click", testConnection);
document.getElementById("load-profiles").addEventListener("click", loadProfiles);

async function restoreSettings() {
  const settings = await chrome.storage.sync.get(DEFAULT_SETTINGS);

  for (const [key, value] of Object.entries(settings)) {
    const field = form.elements[key];
    if (!field) continue;

    if (field.type === "checkbox") {
      field.checked = Boolean(value);
    } else if (field.tagName === "SELECT") {
      ensureOption(field, value, value || "Load from Lidarr");
      field.value = value;
    } else {
      field.value = value;
    }
  }
}

async function saveSettings(event) {
  event.preventDefault();
  const settings = getFormSettings();
  await chrome.storage.sync.set(settings);
  setStatus("Settings saved.");
}

async function testConnection() {
  setStatus("Testing connection...");
  const response = await chrome.runtime.sendMessage({
    type: "LIDARR_TEST_CONNECTION",
    payload: getConnectionSettings()
  });

  if (response?.ok) {
    setStatus(`Connected to Lidarr ${response.result?.version || ""}`.trim());
  } else {
    setStatus(response?.error || "Connection failed.", true);
  }
}

async function loadProfiles() {
  setStatus("Loading folders and profiles...");
  const response = await chrome.runtime.sendMessage({
    type: "LIDARR_LOAD_PROFILES",
    payload: getConnectionSettings()
  });

  if (!response?.ok) {
    setStatus(response?.error || "Could not load Lidarr settings.", true);
    return;
  }

  fillSelect(
    form.elements.rootFolderPath,
    response.result.rootFolders,
    (folder) => folder.path,
    (folder) => folder.path
  );
  fillSelect(
    form.elements.qualityProfileId,
    response.result.qualityProfiles,
    (profile) => profile.id,
    (profile) => profile.name
  );
  fillSelect(
    form.elements.metadataProfileId,
    response.result.metadataProfiles,
    (profile) => profile.id,
    (profile) => profile.name
  );

  setStatus("Loaded Lidarr folders and profiles. Save when ready.");
}

function getConnectionSettings() {
  return {
    lidarrUrl: form.elements.lidarrUrl.value.trim(),
    apiKey: form.elements.apiKey.value.trim()
  };
}

function getFormSettings() {
  return {
    lidarrUrl: form.elements.lidarrUrl.value.trim().replace(/\/+$/, ""),
    apiKey: form.elements.apiKey.value.trim(),
    rootFolderPath: form.elements.rootFolderPath.value,
    qualityProfileId: form.elements.qualityProfileId.value,
    metadataProfileId: form.elements.metadataProfileId.value,
    searchForNewAlbum: form.elements.searchForNewAlbum.checked
  };
}

function fillSelect(select, items, getValue, getLabel) {
  const previousValue = select.value;
  select.textContent = "";

  for (const item of items || []) {
    const option = document.createElement("option");
    option.value = getValue(item);
    option.textContent = getLabel(item);
    select.append(option);
  }

  if ([...select.options].some((option) => option.value === previousValue)) {
    select.value = previousValue;
  }
}

function ensureOption(select, value, label) {
  if (!value || [...select.options].some((option) => option.value === String(value))) {
    return;
  }

  const option = document.createElement("option");
  option.value = value;
  option.textContent = label;
  select.append(option);
}

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}
