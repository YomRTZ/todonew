# Todo App (Frontend + Backend + PostgreSQL)

A simple three-service Todo application structured so additional services like Nginx and Redis can be added cleanly later.

## Services

| Service | Tech | Port | Source |
| --- | --- | --- | --- |
| `frontend` | React + Vite (served with `serve`) | `5173` | `./frontend` |
| `backend` | Node.js + Express + `pg` | `5000` | `./backend` |
| `postgres` | PostgreSQL 16 | `5432` | `postgres:16-alpine` image |

The backend automatically initializes the `todos` table on startup, so no separate `postgres/` folder or `Dockerfile` is needed.

## Run with Docker Compose

Optional: copy `.env.example` to `.env` if you want to customize ports or credentials (defaults work out of the box).

```bash
docker compose up --build
```

- Frontend: http://localhost:5173
- Backend API: http://localhost:5000/api/todos
- Health Check: http://localhost:5000/api/health

Stop all services:

```bash
docker compose down
```

Stop and wipe the PostgreSQL data volume:

```bash
docker compose down -v
```

## Run locally without Docker

1. Start a local PostgreSQL instance with database `tododb` (matching `.env.example`).
2. Start the backend:
   ```bash
   cd backend
   npm install
   npm run dev
   ```
3. Start the frontend in a second terminal:
   ```bash
   cd frontend
   npm install
   npm run dev
   ```

## API Endpoints

- `GET /api/health` — service and database health check
- `GET /api/todos` — list all todos
- `POST /api/todos` — create a todo (`{ "title": "Buy milk" }`)
- `PATCH /api/todos/:id` — update `title` and/or `completed`
- `DELETE /api/todos/:id` — delete a todo

## Ready for Next Steps

- **Redis:** add a `redis` service on `app-network` in `docker-compose.yml` and pass `REDIS_URL=redis://redis:6379` to `backend`.
- **Nginx:** add an `nginx` reverse proxy service on `app-network`, route `/api` to `backend:5000` and `/` to `frontend:5173`, and set `VITE_API_URL=/api`.
