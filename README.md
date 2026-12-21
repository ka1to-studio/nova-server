# NOVA SERVER

Backend starter for the **Капля** HTML messenger. It provides account registration/login, PostgreSQL storage, document API, file uploads and Socket.IO events.

> Important: this is the server package, not a finished production deployment. It must be deployed and connected to the HTML. Do not publish `.env` or share `JWT_SECRET` / database credentials.

## 1. What is included

- Email + password registration and login (bcrypt password hashes, JWT sessions).
- PostgreSQL database and automatic table creation on startup.
- JSON document API compatible with the main data paths used by `Kaplya-demo.html`.
- 10 MB default upload limit.
- Socket.IO typing events and online presence events.
- `public/nova-client.js` browser adapter starter.

## 2. Deploy on Railway

1. Create a new Railway project and add a **PostgreSQL** database.
2. Upload this folder to a GitHub repository, then connect that repository to Railway.
3. In the server service variables, add:
   - `DATABASE_URL` — use Railway's PostgreSQL connection variable.
   - `JWT_SECRET` — a long random value (at least 32 characters).
   - `CLIENT_ORIGIN` — the exact deployed website origin, e.g. `https://your-site.netlify.app`.
   - `MAX_UPLOAD_MB=10`
4. Railway uses `npm start` automatically from `package.json`.
5. After deployment, open `https://YOUR-SERVER/health`. Expected response: `{"ok":true,"service":"NOVA SERVER"}`.
6. Set the frontend's `NOVA_API` to the server origin.

## 3. Local run

Requires Node.js 20+ and PostgreSQL.

```bash
npm install
cp .env.example .env
# Edit .env and set DATABASE_URL and JWT_SECRET
npm start
```

## 4. Connect the HTML

The uploaded HTML currently calls `claude.use('db')`, `claude.use('user')`, `claude.use('assets')`, and `claude.use('room')`. Those are Claude-hosted APIs; a normal website does not have them. The demo also seeds bot users and saves data in `localStorage`.

The adapter in `public/nova-client.js` is the replacement foundation. It exposes `Nova.db`, `Nova.user`, `Nova.assets`, and `Nova.room`. The HTML still needs a small integration pass:
- add an email/password login and registration screen;
- replace the `window.claude` boot block with `Nova.connect()` and the logged-in user;
- remove the demo seed/bots and localStorage database;
- wire the profile image URL helper to `Nova.assetUrl`;
- load `/socket.io/socket.io.js` and `/nova-client.js`.

The adapter is a starter and must be tested against the final edited HTML before public launch. In particular, real-time document refresh currently uses a lightweight refresh event; for production, add scoped room subscriptions and database-backed presence.

## 5. API overview

- `POST /api/auth/register` `{email,password,name}`
- `POST /api/auth/login` `{email,password}`
- `GET /api/auth/me` (Bearer token)
- `GET /api/users/search?q=...`
- `GET /api/docs?prefix=chats/`
- `GET /api/docs/doc?path=...`
- `PUT /api/docs/doc` `{path,data}`
- `PATCH /api/docs/doc` `{path,data}`
- `DELETE /api/docs/doc?path=...`
- `POST /api/assets` multipart field `file`
- `GET /api/assets/:id`
- `DELETE /api/assets/:id`
- `GET /health`

## 6. Security notes

- Keep `JWT_SECRET` and `DATABASE_URL` only in Railway environment variables.
- Use HTTPS in deployment.
- Set `CLIENT_ORIGIN` to your actual website origin, not `*`, after testing.
- Review chat membership and ownership rules before inviting real users.
- Back up PostgreSQL and uploaded files.
