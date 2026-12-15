# GoalMakers – SDG Volunteer Platform

Matches volunteers' skills and weekly availability with projects supporting the UN Sustainable Development Goals.

**Stack:** Node.js (Express) · SQL (SQLite, via Node's built-in `node:sqlite`) · single-file HTML+CSS+JS frontend (`public/index.html`). Requires Node 22.13+.

```
npm install
npm start          # http://localhost:3000  (auto-creates data/volunteer.db and demo data)
npm test           # end-to-end API test on a temp database
npm run reset      # wipe the database and re-seed
```

Demo logins (password `demo1234`): `volunteer@demo.org`, `organizer@demo.org`.
Set `SEED_DEMO=0` to skip demo data, `PORT` / `DB_PATH` to configure.

## Stages
1. **Profiles** – volunteers: skills (3 levels), country, remote preference, weekly UTC availability grid. Organizers: projects with SDG, skills (required / nice-to-have), time slots.
2. **Matching** (`server/matching.js`) – score = 60% skills + 25% availability overlap + 15% location. Volunteers see ranked projects; organizers see ranked volunteers.
3. **Task tracking** – applications → accepted team → tasks (assign/claim, status, hours logged). Organizer must *verify* hours.
4. **Certificates** – issued per volunteer per project from verified hours only; public verification at `#/certificate/<code>`; print to PDF.

Schema: `server/schema.sql`. API routes: `server/index.js`.

## Notifications & email
Key events (application received/accepted/declined, task assigned/done/verified, certificate issued) create an in-app notification (🔔) **and** an email. Users can switch emails off from the bell menu.

Email uses SMTP via nodemailer. Copy `.env.example` to `.env` and set `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` and `APP_URL`. With no `SMTP_HOST`, nothing is sent: emails are printed to the console and written to `data/outbox.log`.
When using real SMTP, run with `SEED_DEMO=0` so demo accounts (`*@demo.org`) don't receive mail.

## Social sign-in (Google, GitHub, LinkedIn, Microsoft)
The login and register pages have "continue with" buttons. A button works once you create an OAuth app with that provider and put its keys in `.env`:

| Provider | Create the app at | Redirect URI to register |
|---|---|---|
| Google | console.cloud.google.com → APIs & Services → Credentials → OAuth client ID (Web) | `<APP_URL>/api/auth/oauth/google/callback` |
| GitHub | github.com/settings/developers → New OAuth App | `<APP_URL>/api/auth/oauth/github/callback` |
| LinkedIn | linkedin.com/developers/apps → Create app → Products → add "Sign In with LinkedIn using OpenID Connect" | `<APP_URL>/api/auth/oauth/linkedin/callback` |
| Microsoft | portal.azure.com → App registrations → New (Web) | `<APP_URL>/api/auth/oauth/microsoft/callback` |

Then set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (and the GitHub / LinkedIn / Microsoft equivalents) and `APP_URL` in `.env`, and restart. For local use `APP_URL` is `http://localhost:3000`.

- First-time sign-in creates an account (volunteer, or organizer if chosen on the Join page); the user lands on the profile page.
- If the email already has an account, Google, GitHub and LinkedIn (which verify emails) sign into it. Microsoft does not guarantee email ownership, so it will not log into an existing account.
- `npm test` includes a mock-provider OAuth test, so no real Google account is needed to verify the flow.
