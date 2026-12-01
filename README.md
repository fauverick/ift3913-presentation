# OpenTelemetry microservices demo (IFT 3913)

Minimal e-commerce demo: a static frontend, Flask **Order** and **Payment** services, traces exported to **Jaeger** via OTLP.

## Architecture

- **Frontend** (`:8080`) — calls Order only
- **Order service** (`:5001`) — SQLite orders, calls Payment (trace root in Jaeger)
- **Payment service** (`:5002`) — simulated charge
- **Jaeger** (`:16686` UI, `:4317` OTLP gRPC)

## Prerequisites

- Python 3.10+
- Docker (for Jaeger)

## Setup

```bash
cd Presentation
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
docker compose up -d
```

Jaeger UI: http://localhost:16686

**UI theme:** After `docker compose up -d`, use the **sun/moon icon** in the Jaeger top bar and pick **Dark** (choice is saved in the browser). If the UI still looks washed out, hard-refresh or clear site data for `localhost:16686` once — Jaeger 1.76 can pick up macOS dark mode with incomplete styling until themes are enabled in [`jaeger-ui.json`](jaeger-ui.json).

## Run (three terminals)

From the project root with `venv` activated:

```bash
# Terminal A — payment
OTEL_SERVICE_NAME=payment-service python payment-service/app.py
```

```bash
# Terminal B — order
OTEL_SERVICE_NAME=order-service python order-service/app.py
```

```bash
# Terminal C — frontend
cd frontend && python -m http.server 8081
```

Open http://localhost:8081, click **Place order**, then in Jaeger search service **order-service** and open the latest trace. You should see spans for both **order-service** and **payment-service** on one trace.

### Environment variables

| Variable | Default | Used by |
|----------|---------|---------|
| `OTEL_SERVICE_NAME` | `unknown-service` | Both backends |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4317` | Both backends |
| `PAYMENT_SERVICE_URL` | `http://localhost:5002` | Order only |

Spans are batched; if you stop a service right after a request, wait a second or use Ctrl+C once so the exporter can flush.

## APIs (quick reference)

**Order**

- `GET /api/products`
- `POST /api/orders` — body `{"items":[{"product_id":"macbook","quantity":1}]}` creates one order with those products
- `POST /api/orders/<id>/pay` — charge via payment service (Order → Payment trace)
- `GET /api/orders`
- `GET /health`

**Payment**

- `POST /api/pay` — body: `{"order_id": 1, "amount": 99.99}`
- `GET /health`

## Ports

| Port | Service |
|------|---------|
| 8080 | Static frontend |
| 5001 | Order |
| 5002 | Payment |
| 16686 | Jaeger UI |
| 4317 | OTLP gRPC |
