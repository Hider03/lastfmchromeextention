# Last.fm to Lidarr

A small Chrome extension that adds a **Queue in Lidarr** button to Last.fm album pages.

## Setup

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this folder.
4. Open the extension settings.
5. Enter your Lidarr URL and API key.
6. Click **Load folders and profiles**, choose the defaults, then save.

## Usage

Open a Last.fm album page such as:

```text
https://www.last.fm/music/Artist+Name/Album+Name
```

Click **Queue in Lidarr** near the album header. The extension asks Lidarr to look up the album, chooses the best matching result, adds it with your default settings if needed, leaves the artist unmonitored, marks only the selected album as monitored, then queues a Lidarr `AlbumSearch` command for that album.

Lidarr does not expose a direct "download this new album" queue endpoint. For a new album, this extension uses `POST /api/v1/album` with the nested artist set to `monitored: false` and `addOptions.monitor: "none"`, calls `PUT /api/v1/album/monitor` with only the selected album ID and `monitored: true`, then explicitly calls `POST /api/v1/command` with `name: "AlbumSearch"` and the internal Lidarr album ID. For an album already in your library, it skips the add step, marks only that album monitored, and triggers the same `AlbumSearch` command.

After the command is queued, Lidarr decides whether anything is actually grabbed based on your indexers, download clients, quality profile, delay profile, blocklist, and release preferences. You can watch results in Lidarr's Activity/Queue screen.

## Notes

The extension stores settings in Chrome sync storage. The API key is available to the extension background worker, so only install this locally or from a source you trust.
