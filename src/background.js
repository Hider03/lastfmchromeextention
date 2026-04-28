const DEFAULT_SETTINGS = {
  lidarrUrl: "",
  apiKey: "",
  rootFolderPath: "",
  qualityProfileId: "",
  metadataProfileId: "",
  searchForNewAlbum: true
};

const ALBUM_READY_RETRIES = 8;
const ALBUM_READY_DELAY_MS = 750;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "LIDARR_SEARCH_ALBUM") {
    searchAndAddAlbum(message.payload)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "LIDARR_TEST_CONNECTION") {
    testConnection(message.payload)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "LIDARR_LOAD_PROFILES") {
    loadLidarrSettings(message.payload)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  return false;
});

async function getSettings() {
  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...stored };
}

function normalizeUrl(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

function getHeaders(apiKey) {
  return {
    "X-Api-Key": apiKey,
    "Content-Type": "application/json"
  };
}

async function lidarrFetch(settings, path, options = {}) {
  const lidarrUrl = normalizeUrl(settings.lidarrUrl);
  if (!lidarrUrl) {
    throw new Error("Set your Lidarr URL in the extension options first.");
  }

  if (!settings.apiKey) {
    throw new Error("Set your Lidarr API key in the extension options first.");
  }

  const response = await fetch(`${lidarrUrl}${path}`, {
    ...options,
    headers: {
      ...getHeaders(settings.apiKey),
      ...(options.headers || {})
    }
  });

  if (!response.ok) {
    const body = await safeReadBody(response);
    throw new LidarrApiError(response.status, response.statusText, body);
  }

  if (response.status === 204) {
    return null;
  }

  return response.json();
}

class LidarrApiError extends Error {
  constructor(status, statusText, body) {
    super(`Lidarr returned ${status}: ${formatLidarrErrorBody(body) || statusText}`);
    this.name = "LidarrApiError";
    this.status = status;
    this.body = body;
    this.errors = parseLidarrErrors(body);
  }

  hasErrorCode(errorCode) {
    return this.errors.some((error) => error.errorCode === errorCode);
  }
}

async function safeReadBody(response) {
  try {
    const text = await response.text();
    return text;
  } catch (_error) {
    return "";
  }
}

function parseLidarrErrors(body) {
  try {
    const parsed = JSON.parse(body);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_error) {
    return [];
  }
}

function formatLidarrErrorBody(body) {
  const errors = parseLidarrErrors(body);
  if (errors.length > 0) {
    return errors.map((error) => error.errorMessage).filter(Boolean).join(" ");
  }

  return String(body || "").slice(0, 500);
}

async function testConnection(overrideSettings = {}) {
  const settings = { ...(await getSettings()), ...overrideSettings };
  return lidarrFetch(settings, "/api/v1/system/status");
}

async function loadLidarrSettings(overrideSettings = {}) {
  const settings = { ...(await getSettings()), ...overrideSettings };
  const [rootFolders, qualityProfiles, metadataProfiles] = await Promise.all([
    lidarrFetch(settings, "/api/v1/rootfolder"),
    lidarrFetch(settings, "/api/v1/qualityprofile"),
    lidarrFetch(settings, "/api/v1/metadataprofile")
  ]);

  return { rootFolders, qualityProfiles, metadataProfiles };
}

async function searchAndAddAlbum(album) {
  const settings = await getSettings();
  validateAddSettings(settings);

  const localAlbum = await findExistingAlbum(settings, buildRequestedAlbum(album));
  if (localAlbum?.id) {
    await monitorAlbum(settings, localAlbum.id);
    const command = await triggerAlbumSearch(settings, localAlbum.id);

    return {
      status: "alreadyExists",
      matchedTitle: localAlbum.title,
      matchedArtist: getArtistName(localAlbum) || album.artist,
      foreignAlbumId: localAlbum.foreignAlbumId,
      albumId: localAlbum.id,
      commandId: command?.id || null
    };
  }

  const { results: lookupResults, term } = await lookupAlbum(settings, album);

  if (!Array.isArray(lookupResults) || lookupResults.length === 0) {
    throw new Error(`No Lidarr lookup result found for "${term}".`);
  }

  const match = findBestAlbumMatch(lookupResults, album);
  const payload = buildAddPayload(match, settings);
  let added;
  try {
    added = await lidarrFetch(settings, "/api/v1/album", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  } catch (error) {
    if (error instanceof LidarrApiError && error.hasErrorCode("AlbumExistsValidator")) {
      const existingAlbum = await findExistingAlbum(settings, match);
      if (!existingAlbum?.id) {
        throw new Error("Album is already in Lidarr, but I could not find its local Lidarr album ID to queue a search.");
      }

      await monitorAlbum(settings, existingAlbum.id);
      const command = await triggerAlbumSearch(settings, existingAlbum.id);

      return {
        status: "alreadyExists",
        matchedTitle: match.title,
        matchedArtist: getArtistName(match),
        foreignAlbumId: match.foreignAlbumId,
        albumId: existingAlbum?.id || null,
        commandId: command?.id || null
      };
    }

    throw error;
  }

  const addedAlbum = await waitForAlbumRecord(settings, added || match);
  if (!addedAlbum?.id) {
    throw new Error("Lidarr added the album, but it was not ready to search yet. Try Queue in Lidarr again in a few seconds.");
  }

  await monitorAlbum(settings, addedAlbum.id);

  const command = await triggerAlbumSearch(settings, addedAlbum.id);

  return {
    status: command?.id ? "searchQueued" : "added",
    added: addedAlbum,
    matchedTitle: match.title,
    matchedArtist: getArtistName(match),
    foreignAlbumId: match.foreignAlbumId,
    albumId: addedAlbum.id,
    commandId: command?.id || null
  };
}

async function lookupAlbum(settings, album) {
  const terms = buildLookupTerms(album);
  const failures = [];

  for (const term of terms) {
    try {
      const results = await lidarrFetch(
        settings,
        `/api/v1/album/lookup?term=${encodeURIComponent(term)}`
      );

      if (Array.isArray(results) && results.length > 0) {
        return { results, term };
      }
    } catch (error) {
      if (!(error instanceof LidarrApiError) || !isRetryableLookupError(error)) {
        throw error;
      }

      failures.push(error.message);
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `Lidarr album lookup failed for ${terms.map((term) => `"${term}"`).join(", ")}. ${failures[0]}`
    );
  }

  return { results: [], term: terms[0] || "" };
}

function isRetryableLookupError(error) {
  return error.status === 500 || error.status === 502 || error.status === 503 || error.status === 504;
}

async function triggerAlbumSearch(settings, albumId) {
  return lidarrFetch(settings, "/api/v1/command", {
    method: "POST",
    body: JSON.stringify({
      name: "AlbumSearch",
      albumIds: [albumId]
    })
  });
}

async function monitorAlbum(settings, albumId) {
  return lidarrFetch(settings, "/api/v1/album/monitor", {
    method: "PUT",
    body: JSON.stringify({
      albumIds: [albumId],
      monitored: true
    })
  });
}

async function findExistingAlbum(settings, album) {
  const artistId = album.artist?.id;
  const albums = await lidarrFetch(
    settings,
    artistId ? `/api/v1/album?artistId=${encodeURIComponent(artistId)}` : "/api/v1/album"
  );

  if (!Array.isArray(albums)) {
    return null;
  }

  const foreignAlbumId = normalizeText(album.foreignAlbumId);
  const title = normalizeText(album.title);
  const artist = normalizeText(getArtistName(album));

  return (
    albums.find((candidate) => foreignAlbumId && normalizeText(candidate.foreignAlbumId) === foreignAlbumId) ||
    albums.find(
      (candidate) =>
        normalizeText(candidate.title) === title && normalizeText(getArtistName(candidate)) === artist
    ) ||
    null
  );
}

async function waitForAlbumRecord(settings, album) {
  if (album?.id) {
    try {
      const current = await fetchAlbumById(settings, album.id);
      if (current?.id) {
        return current;
      }
    } catch (_error) {
      // Newly added albums can be briefly unavailable while Lidarr finishes creating records.
    }
  }

  for (let attempt = 0; attempt < ALBUM_READY_RETRIES; attempt += 1) {
    const existingAlbum = await findExistingAlbum(settings, album);
    if (existingAlbum?.id) {
      return existingAlbum;
    }

    await delay(ALBUM_READY_DELAY_MS);
  }

  return null;
}

async function fetchAlbumById(settings, albumId) {
  return lidarrFetch(settings, `/api/v1/album/${encodeURIComponent(albumId)}`);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function validateAddSettings(settings) {
  const missing = [];
  if (!normalizeUrl(settings.lidarrUrl)) missing.push("Lidarr URL");
  if (!settings.apiKey) missing.push("API key");
  if (!settings.rootFolderPath) missing.push("root folder");
  if (!Number(settings.qualityProfileId)) missing.push("quality profile");
  if (!Number(settings.metadataProfileId)) missing.push("metadata profile");

  if (missing.length > 0) {
    throw new Error(`Set ${missing.join(", ")} in the extension options first.`);
  }
}

function buildRequestedAlbum(album) {
  return {
    title: album.album,
    artistName: album.artist,
    foreignAlbumId: album.mbid
  };
}

function buildLookupTerms(album) {
  const artist = normalizeSpaces(album.artist);
  const title = normalizeSpaces(album.album);
  return uniqueValues([
    artist && title ? `${artist} - ${title}` : "",
    artist && title ? `${artist} ${title}` : "",
    artist && title ? `${title} ${artist}` : "",
    title
  ]);
}

function uniqueValues(values) {
  return [...new Set(values.map(normalizeSpaces).filter(Boolean))];
}

function normalizeSpaces(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function buildAddPayload(album, settings) {
  const qualityProfileId = Number(settings.qualityProfileId);
  const metadataProfileId = Number(settings.metadataProfileId);

  return {
    ...album,
    artist: album.artist
      ? {
          ...album.artist,
          monitored: false,
          rootFolderPath: settings.rootFolderPath,
          qualityProfileId,
          metadataProfileId,
          addOptions: {
            ...(album.artist.addOptions || {}),
            monitor: "none",
            searchForNewAlbum: false
          }
        }
      : album.artist,
    monitored: true,
    rootFolderPath: settings.rootFolderPath,
    qualityProfileId,
    metadataProfileId,
    addOptions: {
      ...(album.addOptions || {}),
      monitor: "none",
      searchForNewAlbum: Boolean(settings.searchForNewAlbum)
    }
  };
}

function findBestAlbumMatch(results, requested) {
  const requestedArtist = normalizeText(requested.artist);
  const requestedAlbum = normalizeText(requested.album);
  const requestedMbid = normalizeText(requested.mbid);

  const scored = results.map((result, index) => {
    let score = 0;
    const title = normalizeText(result.title);
    const artist = normalizeText(getArtistName(result));
    const foreignAlbumId = normalizeText(result.foreignAlbumId);

    if (requestedMbid && foreignAlbumId === requestedMbid) score += 100;
    if (title === requestedAlbum) score += 30;
    if (artist === requestedArtist) score += 30;
    if (title.includes(requestedAlbum) || requestedAlbum.includes(title)) score += 10;
    if (artist.includes(requestedArtist) || requestedArtist.includes(artist)) score += 10;

    return { result, index, score };
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored[0].result;
}

function getArtistName(album) {
  return (
    album.artist?.artistName ||
    album.artist?.name ||
    album.artistName ||
    album.artist?.title ||
    ""
  );
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, "and")
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
