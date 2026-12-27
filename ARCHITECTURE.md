# How the Todo App Works in Docker

This guide explains **how the three services communicate**, **how they share and store data**, and **how Docker builds and starts them**.

---

## 1. The Big Picture

There are **two different places** where code runs:

1. **Your browser** (on your host machine, outside Docker)
2. **Docker containers** (inside the `app-network` bridge network)

```mermaid
flowchart LR
    Browser["Browser (Host Machine)"]

    subgraph Docker["Docker Network: app-network"]
        Frontend["frontend<br/>container :5173<br/>(serves built React files)"]
        Backend["backend<br/>container :5000<br/>(Node.js + Express)"]
        Postgres["postgres<br/>container :5432<br/>(postgres:16-alpine)"]
    end

    Volume[("Volume: postgres_data<br/>/var/lib/postgresql/data")]

    Browser -->|"1. http://localhost:5173"| Frontend
    Browser -->|"2. http://localhost:5000/api/todos"| Backend
    Backend -->|"3. postgres:5432 (internal DNS)"| Postgres
    Postgres ---|"persists data"| Volume
```

### The #1 Rule to Remember

- **Container -> Container** uses the **Docker Compose service name** as the hostname (for example, `postgres`).
- **Browser -> Container** uses **`localhost` and the published host port** (for example, `http://localhost:5000/api`).

Why? Because React runs **inside your browser**, not inside the `frontend` container. Your browser does not know what `backend` or `postgres` mean on Docker's internal network.

---

## 2. How Services Communicate

All three services join the same bridge network defined in `docker-compose.yml`:

```yaml
networks:
  app-network:
    driver: bridge
```

Docker automatically runs an internal DNS server on `app-network`. Any container on that network can reach another container by its **service name** (`postgres`, `backend`, `frontend`).

### Communication Map

| From | To | Address Used | Protocol / Purpose |
| --- | --- | --- | --- |
| Browser | `frontend` | `http://localhost:5173` | Downloads HTML, CSS, and JS built by Vite |
| Browser (React JS) | `backend` | `http://localhost:5000/api` | Calls REST API (`GET/POST/PATCH/DELETE /todos`) |
| `backend` container | `postgres` container | `postgres:5432` | SQL queries via `pg` (`DB_HOST=postgres`) |
| Host tools (e.g., pgAdmin / `psql`) | `postgres` container | `localhost:5432` | Optional direct DB access via published port |

### Why `backend` Does NOT Use `localhost` for PostgreSQL

Inside the `backend` container, `localhost` means **the backend container itself** — not your computer and not the `postgres` container.

That is why `docker-compose.yml` sets:

```yaml
environment:
  DB_HOST: postgres
  DB_PORT: 5432
```

When running the backend directly on your machine (outside Docker), `backend/src/db.js` falls back to `localhost:5432`.

### Why CORS Exists Here

- The frontend page is served from `http://localhost:5173`
- The backend API is at `http://localhost:5000`

Because the **ports differ**, the browser treats them as **different origins**. So `backend/src/server.js` allows requests from `CORS_ORIGIN` (`http://localhost:5173`).

### Full Request Flow (Adding a Todo)

```mermaid
sequenceDiagram
    participant U as User / Browser
    participant F as frontend (:5173)
    participant B as backend (:5000)
    participant P as postgres (:5432)

    U->>F: GET http://localhost:5173
    F-->>U: index.html + compiled React bundle
    U->>B: GET http://localhost:5000/api/todos
    B->>P: SELECT * FROM todos ORDER BY created_at DESC, id DESC
    P-->>B: rows
    B-->>U: JSON array of todos
    U->>B: POST http://localhost:5000/api/todos { title: "Learn Docker" }
    B->>P: INSERT INTO todos (title) VALUES ($1) RETURNING *
    P-->>B: created row
    B-->>U: 201 Created + JSON todo
```

Notice that after sending the initial static files, the `frontend` container is **not** involved in API requests. The browser talks directly to `backend`.

---

## 3. How Data and Configuration Are Shared

### Database Persistence (Named Volume)

Containers are temporary — if you remove a container, files inside it disappear. To keep your todos safe, `docker-compose.yml` mounts a named volume onto PostgreSQL's data directory:

```yaml
volumes:
  - postgres_data:/var/lib/postgresql/data
```

| Command | Keeps `postgres_data`? | Result |
| --- | --- | --- |
| `docker compose restart` | Yes | Data preserved |
| `docker compose down` | Yes | Containers & network removed, data preserved |
| `docker compose down -v` | **No** | Volume deleted, database starts fresh |

### Config Sharing: Build-Time vs Runtime

This is another important difference between `frontend` and `backend`:

| Service | Variable | When It Is Read | Where It Is Set |
| --- | --- | --- | --- |
| `frontend` | `VITE_API_URL` | **Build time** (`npm run build`) | `build.args` in `docker-compose.yml` + `ARG`/`ENV` in `frontend/Dockerfile` |
| `backend` | `PORT`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `CORS_ORIGIN` | **Runtime** (when Node starts) | `environment:` in `docker-compose.yml` |
| `postgres` | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | **First container boot** (empty volume only) | `environment:` in `docker-compose.yml` |

> If you change `VITE_API_URL`, you must **rebuild** the frontend image (`docker compose up --build frontend`) because Vite bakes that URL into the static JS files.

### Schema Sharing (No Separate `postgres/` Folder)

The `postgres` service pulls the official `postgres:16-alpine` image directly. The `backend` owns the schema: when `backend/src/server.js` starts, it calls `initDb()` in `backend/src/db.js`, which runs `CREATE TABLE IF NOT EXISTS todos (...)` with retry logic.

---

## 4. How Services Are Built and Deployed in Docker

### Step 1: Images Are Built or Pulled

| Service | Image Source | What Happens |
| --- | --- | --- |
| `postgres` | `image: postgres:16-alpine` | Pulled directly from Docker Hub (no Dockerfile needed) |
| `backend` | `build: ./backend` | Installs production npm packages and copies `src/` into `node:22-alpine` |
| `frontend` | `build: ./frontend` | **Stage 1 (`build`)**: installs deps, runs `npm run build` with `VITE_API_URL`. **Stage 2**: copies only `dist/` into a fresh `node:22-alpine` image with `serve` |

### Step 2: Containers Start in Health-Checked Order

Using `depends_on` with `condition: service_healthy` ensures a service does not start until its dependency is actually ready (not just started):

```mermaid
flowchart LR
    P["1. postgres starts"] --> PH{"pg_isready passes"}
    PH -->|"healthy"| B["2. backend starts<br/>runs initDb()"]
    B --> BH{"GET /api/health returns 200"}
    BH -->|"healthy"| F["3. frontend starts<br/>serves dist/ on :5173"]
```

- **`postgres` healthcheck:** `pg_isready -U postgres -d tododb`
- **`backend` healthcheck:** Node `fetch('http://localhost:5000/api/health')` which runs `SELECT 1` against PostgreSQL
- **`frontend`:** Starts only after `backend` reports healthy

### Step 3: Ports Expose Services to Your Machine

In `ports: - "HOST:CONTAINER"`:

- `"5173:5173"` -> host `5173` forwards to `frontend` container port `5173`
- `"5000:5000"` -> host `5000` forwards to `backend` container port `5000`
- `"5432:5432"` -> host `5432` forwards to `postgres` container port `5432`

Inside `app-network`, containers **always** talk to the container port (the right side), even if you change the host port (the left side).

---

## 5. Useful Commands for Inspecting Docker

```bash
# Build images and start all 3 services
docker compose up --build

# Start in the background
docker compose up -d --build

# See status and health of each service
docker compose ps

# Follow logs (all services, or one service)
docker compose logs -f
docker compose logs -f backend

# Verify backend can reach postgres over app-network
docker compose exec backend wget -qO- http://localhost:5000/api/health

# Open a PostgreSQL shell inside the postgres container
docker compose exec postgres psql -U postgres -d tododb -c "SELECT * FROM todos;"

# Stop containers (keeps database data)
docker compose down

# Stop containers AND delete the postgres_data volume
docker compose down -v
```

---

## 6. How This Grows When We Add Nginx and Redis

Because everything already shares `app-network`, adding new services later is small and clean:

```mermaid
flowchart LR
    Browser["Browser"]
    Nginx["nginx (:80)<br/>single entry point"]
    Frontend["frontend (:5173)<br/>internal only"]
    Backend["backend (:5000)<br/>internal only"]
    Redis["redis (:6379)<br/>cache"]
    Postgres["postgres (:5432)<br/>database"]

    Browser -->|"http://localhost"| Nginx
    Nginx -->|"/"| Frontend
    Nginx -->|"/api/*"| Backend
    Backend -->|"redis:6379"| Redis
    Backend -->|"postgres:5432"| Postgres
```

| Future Service | What Changes |
| --- | --- |
| **Redis** | Add `redis` (`image: redis:7-alpine`) on `app-network`, pass `REDIS_URL=redis://redis:6379` to `backend`. `backend` caches `GET /api/todos` and clears cache on `POST`/`PATCH`/`DELETE`. |
| **Nginx** | Add `nginx` on `app-network` exposing port `80`. Route `/` -> `http://frontend:5173` and `/api` -> `http://backend:5000`. Set `VITE_API_URL=/api` (same origin — no more CORS needed!). Optionally remove host `ports:` from `frontend`, `backend`, `redis`, and `postgres` so only Nginx is exposed. |
