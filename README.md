# Focus Room — Made by Rio & Adi

## Run locally

Requires Node.js 18 or newer. From this folder, run `node server.mjs` and open `http://localhost:3000`.

## Live users

The optional share dialog asks for a display name and consent before sending that name plus timer state. The public Live Users page shows opt-in sessions only. The server keeps sessions in memory, removes them after 40 seconds without an update, and does not save session history.

## Publishing

The site includes a `render.yaml` blueprint for a Node web service. Deploy this folder to a Node-capable host to get a public URL. The 720p background loop is in `assets/background.mp4`; `assets/completion.mp4` plays full screen when the timer ends.

Visitors can change their own timer duration. The public site does not expose controls for editing its shared content or background; changing those requires access to the hosting/project files.

