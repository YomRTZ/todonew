# Deployment, Networking & Nginx Fixes

## Problem

Deploying to Dokploy failed with:

```text
Container todo-todo-upbe8r-backend-1 Error dependency backend failed to start
Container todo-todo-upbe8r-nginx-1 not started: condition "service_healthy" of service "backend" not met
dependency failed to start: container todo-todo-upbe8r-backend-1 is unhealthy
Error: Docker command failed
```

Additionally, port mapping, Traefik routing (`dokploy-network`), and Nginx proxy settings were misconfigured for Dokploy.

## Files Changed

| File | Purpose |
| --- | --- |
| `docker-compose.yml` | Fixed backend healthcheck, Dokploy network/port exposure, Traefik network label, and explicit `depends_on` conditions |
| `backend/src/server.js` | Bound Express explicitly to `0.0.0.0` and logged database healthcheck failures |
| `nginx/default.conf` | Converted to LF line endings, added Docker DNS resolution, preserved HTTPS forwarded headers, and handled `/api` without a trailing slash |

---

## Detailed Changes

### 1. `docker-compose.yml`

- **Backend healthcheck:**
  - Switched from `CMD-SHELL` with `http://localhost:5000/api/health` to exec form (`CMD`) with `http://127.0.0.1:5000/api/health` to avoid IPv6 (`::1`) vs IPv4 mismatches on `node:22-alpine`.
  - Logged non-OK HTTP status codes and fetch errors instead of swallowing them silently.
  - Increased `start_period` from `10s` to `30s` to cover `initDb()` retries (`10 × 2s = 20s`).
  - Fixed minor YAML indentation under `backend.networks`.
- **Nginx ports & Dokploy traffic:**
  - Replaced `ports: ["80:80"]` with `expose: ["80"]` (Dokploy's Traefik already binds host port `80`).
  - Re-added `dokploy-network` (`external: true`) to `nginx` and top-level `networks`.
  - Added label `traefik.docker.network=dokploy-network` so Traefik selects the `dokploy-network` IP rather than `public-network` or `private-network`.
  - Kept `internal: true` on `private-network` to isolate `postgres` and `backend` from external access.
  - Made `nginx.depends_on` explicit: `frontend` (`service_started`) and `backend` (`service_healthy`).

> **Note:** Earlier commit `b16ddb9` on `origin/main` still had `ports: ["80:80"]` and no `dokploy-network`. These changes must be committed and pushed so Dokploy pulls them.

```diff
     healthcheck:
       test:
         [
-          "CMD-SHELL",
-          "node -e \"fetch('http://localhost:5000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))\"",
+          "CMD",
+          "node",
+          "-e",
+          "fetch('http://127.0.0.1:5000/api/health').then(r => { if (!r.ok) console.error('HTTP ' + r.status); process.exit(r.ok ? 0 : 1); }).catch(e => { console.error(e); process.exit(1); })",
         ]
       interval: 10s
       timeout: 5s
       retries: 5
-      start_period: 10s
+      start_period: 30s
     networks:
-       - private-network
+      - private-network
```

```diff
   nginx:
     image: nginx:alpine
     restart: unless-stopped
-    ports:
-      - "80:80"
+    expose:
+      - "80"
     volumes:
       - ./nginx/default.conf:/etc/nginx/conf.d/default.conf:ro
     depends_on:
-      - frontend
-      - backend
+      frontend:
+        condition: service_started
+      backend:
+        condition: service_healthy
+    labels:
+      - "traefik.docker.network=dokploy-network"
     networks:
       - public-network
       - private-network
+      - dokploy-network
```

```diff
   private-network:
     driver: bridge
     internal: true
+
+  dokploy-network:
+    external: true
```

### 2. `backend/src/server.js`

- Bound `app.listen(PORT, '0.0.0.0', ...)` so the server explicitly listens on all IPv4 interfaces (reachable by both the `127.0.0.1` healthcheck and `nginx` over `private-network`).
- Logged `err.message` when `SELECT 1` fails in `GET /api/health` to make unhealthy status diagnosable in container logs.

```diff
   } catch (err) {
+    console.error('Healthcheck database query failed:', err.message);
     res.status(503).json({ status: 'error', database: 'disconnected' });
   }
```

```diff
-  const server = app.listen(PORT, () => {
-    console.log(`Backend server running on http://localhost:${PORT}`);
+  const server = app.listen(PORT, '0.0.0.0', () => {
+    console.log(`Backend server running on http://0.0.0.0:${PORT}`);
   });
```

### 3. `nginx/default.conf`

- Converted line endings from CRLF (`\r\n`) to LF (`\n`).
- Added `map $http_x_forwarded_proto $forwarded_proto` so HTTPS forwarded by Traefik is preserved instead of overwritten with `http`.
- Added `absolute_redirect off;` so redirects stay relative behind HTTP/HTTPS proxies.
- Added Docker's embedded DNS resolver (`resolver 127.0.0.11 valid=30s ipv6=off;`) and upstream variables (`$frontend_upstream`, `$backend_upstream`) so container IP changes after redeploys do not cause `502 Bad Gateway`.
- Added `location = /api { return 301 /api/; }` so `/api` without a trailing slash does not fall through to `frontend`.
- Added `proxy_http_version 1.1`, `X-Forwarded-For`, and `X-Forwarded-Proto` headers to `location /` to match `location /api/`.

```diff
+map $http_x_forwarded_proto $forwarded_proto {
+    default $http_x_forwarded_proto;
+    ""      $scheme;
+}
 
 server {
     listen 80;
     server_name _;
+    absolute_redirect off;
+
+    # Use Docker's embedded DNS so container IP changes do not cause 502s
+    resolver 127.0.0.11 valid=30s ipv6=off;
 
     location / {
-        proxy_pass http://frontend:5173;
+        set $frontend_upstream http://frontend:5173;
+        proxy_pass $frontend_upstream;
+        proxy_http_version 1.1;
         proxy_set_header Host $host;
         proxy_set_header X-Real-IP $remote_addr;
+        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
+        proxy_set_header X-Forwarded-Proto $forwarded_proto;
+    }
+
+    location = /api {
+        return 301 /api/;
     }
 
     location /api/ {
-        proxy_pass http://backend:5000/api/;
+        set $backend_upstream http://backend:5000;
+        proxy_pass $backend_upstream;
+        proxy_http_version 1.1;
         proxy_set_header Host $host;
         proxy_set_header X-Real-IP $remote_addr;
         proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
-        proxy_set_header X-Forwarded-Proto $scheme;
+        proxy_set_header X-Forwarded-Proto $forwarded_proto;
     }
 }
```

---

## Verification Done

- `docker compose config` passed with exit code `0` (valid Compose schema and interpolation).
- `node --check backend/src/server.js` passed with no syntax errors.
- Confirmed `nginx/default.conf` contains no carriage return (`\r`) bytes.

---

## Next Steps (Git & Dokploy)

1. Commit and push these changes to your remote repository:
   ```bash
   git add docker-compose.yml backend/src/server.js nginx/default.conf CHANGES.md
   git commit -m "Fix Dokploy networking, nginx config, and backend healthcheck"
   git push
   ```
2. In Dokploy → **Domains**, verify your domain targets:
   - **Service:** `nginx`
   - **Container Port:** `80`
   - No `80:80` host port mapping configured.
3. Redeploy. If `todo-todo-upbe8r-backend-1` still becomes unhealthy, inspect its container logs on Dokploy and check:
   - **`DATABASE_URL`**: In `backend/src/db.js`, if `DATABASE_URL` is set in Dokploy's Environment tab, it overrides `DB_HOST=postgres` / `DB_PORT=5432`.
   - **Existing Postgres volume credentials**: `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB` only apply on the first boot of an empty `postgres_data` volume. If they were changed later, Postgres keeps the original credentials.
