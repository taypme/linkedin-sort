# linkedin-sort

`linkedin-sort` is a local LinkedIn triage tool made of:

- a Node.js WebSocket bridge in `./node`
- a Chrome extension in `./ext`
- JSON persistence in `./json`

It is designed for sorting LinkedIn connections on this page:

- <https://www.linkedin.com/mynetwork/invite-connect/connections/>

## What It Does

On the LinkedIn connections page, the Chrome extension shows a bottom-right panel with the next unsorted connection and where they work.

- `Right Arrow`: keep the connection
- `Left Arrow`: remove the connection on LinkedIn

Kept connections are written to:

- `./json/kept-connections.json`

Removed connections are written to:

- `./json/removed-connections.json`

An "unsorted" connection means one that is not already present in either JSON file.

## Setup

### 1. Install bridge dependencies

```bash
cd node
npm install
```

### 2. Start the local Node bridge

```bash
cd node
npm start
```

The bridge listens on:

- `ws://127.0.0.1:17335`

### 3. Load the Chrome extension

In Chrome:

1. Open `chrome://extensions`
2. Enable Developer Mode
3. Click `Load unpacked`
4. Select the `./ext` directory

## How To Use

1. Start the Node bridge.
2. Open the LinkedIn connections page:
   <https://www.linkedin.com/mynetwork/invite-connect/connections/>
3. Make sure the extension panel appears in the bottom-right corner.
4. Check the panel before pressing any keys.

The panel should indicate that it is ready for input. Make sure it is showing a connection and is not currently busy before pressing `Left Arrow` or `Right Arrow`.

5. Use `Page Down` to keep scrolling toward the bottom of your connections list.

This matters because LinkedIn lazy-loads more connections as you move down the page.

6. Press:

- `Right Arrow` to keep the current connection
- `Left Arrow` to remove the current connection

## Important Notes

- Check the bottom-right panel before acting. It is the extension’s source of truth for which connection is currently selected.
- There is a delay when removing a connection. After pressing `Left Arrow`, wait for LinkedIn and the extension panel to settle before pressing another key.
- If the panel says the bridge is offline, confirm that `npm start` is still running in `./node`.
- If no new connection appears, press `Page Down` again to load more connections.

## Data Files

- `./json/kept-connections.json`
- `./json/removed-connections.json`

These files are created locally and updated by the Node bridge.

## Development Notes

- Extension files: `./ext`
- Node bridge: `./node/server.mjs`
- Bridge package config: `./node/package.json`

If you change extension code, reload the unpacked extension in Chrome before testing again.
