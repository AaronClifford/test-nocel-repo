# test-nocel-repo

Demo app for [Nocel](https://github.com): uploads files to managed file storage and stores metadata in Postgres.

## Environment variables

| Variable | Description |
|----------|-------------|
| `DATABASE_URL` | Postgres connection string (set by Nocel when a database is attached) |
| `FILE_STORAGE_URL` | Internal file storage API base URL |
| `FILE_STORAGE_API_KEY` | Bearer token for file storage |
| `PORT` | HTTP port (default `3000`) |

## Local run

Requires the env vars above. Nocel injects them when the database and file volume are attached to the project.

```bash
npm install
npm start
```

Open `/` for the file manager UI.
