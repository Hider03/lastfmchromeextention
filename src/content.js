const BUTTON_ID = "lastfm-to-lidarr-button";
const BUTTON_TEXT = "Queue in Lidarr";

init();

let lastUrl = location.href;
const observer = new MutationObserver(() => {
  if (location.href !== lastUrl) {
    lastUrl = location.href;
    window.setTimeout(init, 250);
    return;
  }

  injectButton();
});

observer.observe(document.documentElement, { childList: true, subtree: true });

function init() {
  if (!isAlbumPage()) {
    removeButton();
    return;
  }

  injectButton();
}

function isAlbumPage() {
  const parts = getRawMusicPathParts();
  return parts.length >= 2 && !parts[1].startsWith("+") && parts[1] !== "_";
}

function injectButton() {
  if (!isAlbumPage() || document.getElementById(BUTTON_ID)) {
    return;
  }

  const albumInfo = scrapeAlbumInfo();
  if (!albumInfo.artist || !albumInfo.album) {
    return;
  }

  const target = findButtonTarget();
  if (!target) {
    return;
  }

  const button = document.createElement("button");
  button.id = BUTTON_ID;
  button.type = "button";
  button.className = "lastfm-to-lidarr-button";
  button.textContent = BUTTON_TEXT;
  button.addEventListener("click", () => handleClick(button));

  target.append(button);
}

function removeButton() {
  document.getElementById(BUTTON_ID)?.remove();
}

async function handleClick(button) {
  const albumInfo = scrapeAlbumInfo();
  setButtonState(button, "Queueing search...", true);

  let response;
  try {
    response = await chrome.runtime.sendMessage({
      type: "LIDARR_SEARCH_ALBUM",
      payload: albumInfo
    });
  } catch (error) {
    setButtonState(button, error.message || "Could not contact extension", false);
    window.setTimeout(() => setButtonState(button, BUTTON_TEXT, false), 5000);
    return;
  }

  if (response?.ok) {
    const artist = response.result?.matchedArtist || albumInfo.artist;
    const title = response.result?.matchedTitle || albumInfo.album;
    const prefix = getSuccessPrefix(response.result);
    setButtonState(button, `${prefix}: ${artist} - ${title}`, true);
    return;
  }

  setButtonState(button, response?.error || "Could not queue album search", false);
  window.setTimeout(() => setButtonState(button, BUTTON_TEXT, false), 5000);
}

function setButtonState(button, text, disabled) {
  button.textContent = text;
  button.disabled = disabled;
}

function getSuccessPrefix(result) {
  if (result?.commandId) {
    return "Search queued";
  }

  if (result?.status === "alreadyExists") {
    return "Already in Lidarr";
  }

  return "Added";
}

function scrapeAlbumInfo() {
  const [urlArtist, urlAlbum] = getMusicPathParts();
  const headingText = getText("h1");
  const artist =
    getText(".header-new-title + .header-new-subtitle a") ||
    getText(".catalogue-metadata-description a") ||
    getText('[itemprop="byArtist"]') ||
    urlArtist;

  return {
    artist,
    album: headingText || urlAlbum,
    mbid: findMusicBrainzId(),
    url: location.href
  };
}

function getMusicPathParts() {
  return getRawMusicPathParts().map((part) => decodeURIComponent(part.replace(/\+/g, " ")));
}

function getRawMusicPathParts() {
  const parts = location.pathname.split("/").filter(Boolean);
  const musicIndex = parts.indexOf("music");
  if (musicIndex === -1) {
    return [];
  }

  return parts.slice(musicIndex + 1, musicIndex + 3);
}

function findMusicBrainzId() {
  const musicBrainzLink = document.querySelector('a[href*="musicbrainz.org/release-group/"]');
  const href = musicBrainzLink?.getAttribute("href") || "";
  const match = href.match(/release-group\/([0-9a-f-]{36})/i);
  if (match) {
    return match[1];
  }

  const canonical = document.querySelector('link[rel="canonical"]')?.href || "";
  const canonicalMatch = canonical.match(/[?&]mbid=([0-9a-f-]{36})/i);
  return canonicalMatch?.[1] || "";
}

function findButtonTarget() {
  return (
    document.querySelector(".header-new-actions") ||
    document.querySelector(".header-new-info") ||
    document.querySelector(".content-top-header") ||
    document.querySelector("main") ||
    document.body
  );
}

function getText(selector) {
  return document.querySelector(selector)?.textContent?.replace(/\s+/g, " ").trim() || "";
}
