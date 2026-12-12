# Focus Room — Made by Rio & Adi

## Run locally

Requires Node.js 18 or newer. From this folder, run `node server.mjs` and open `http://localhost:3000`.

## Live users

The optional share dialog asks for a display name and consent before sending that name plus timer state. The public Live Users page shows opt-in sessions only. The server keeps sessions in memory, removes them after 40 seconds without an update, and does not save session history.

## Publishing

The site includes a `render.yaml` blueprint for a Node web service. Deploy this folder to a Node-capable host to get a public URL. The 720p background loop is in `assets/background.mp4`; `assets/completion.mp4` plays full screen when the timer ends.

Visitors can change their own timer duration. The public site does not expose controls for editing its shared content or background; changing those requires access to the hosting/project files.


## Accounts and daily progress

The account page is at /account.html. It stores only a username, a salted scrypt password hash, a login session, and daily study-time totals. Sign-up explains that the owner can see usernames and daily totals. No email or real name is requested.

To enable accounts, add these private Render environment variables: DATABASE_URL (Neon connection string), ADMIN_USERNAME, and ADMIN_PASSWORD (at least 12 characters). Do not put secrets in Git or share them in chat. The owner account is created the first time the server initializes the database; later changes to ADMIN_PASSWORD do not reset an existing account password. The Neon database tables are created automatically at server startup. Without DATABASE_URL, timer and live-session features continue to work, while accounts show that setup is pending.

Study progress is written while a signed-in user runs the timer. The admin dashboard is only available to the account named by ADMIN_USERNAME.
