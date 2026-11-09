import os
import sqlite3
import sys
from datetime import datetime, timezone
import time

import requests
from flask import Flask, jsonify, request
from flask_cors import CORS
from opentelemetry import trace

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from shared.telemetry import instrument_flask, setup_telemetry

PRODUCTS = {
    "macbook": {"name": "Macbook Air 13 inch ", "unit_price": 99.99},
    "iphone": {"name": "iPhone 17", "unit_price": 199.99},
    "airpod": {"name": "Airpods Pro", "unit_price": 49.99},
}

DB_PATH = os.path.join(os.path.dirname(__file__), "orders.db")
PAYMENT_URL = os.environ.get("PAYMENT_SERVICE_URL", "http://localhost:5002")

setup_telemetry()
app = Flask(__name__)
# Local demo: allow any origin (file://, Live Server :5500, etc.)
CORS(app)

tracer = trace.get_tracer(__name__)


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def _exec(conn, sql, params=()):
    # cursor(), not connection.execute(): the SQLite instrumentor only
    # wraps cursors, so connection.execute() never becomes a span.
    cur = conn.cursor()
    cur.execute(sql, params)
    return cur


def _execmany(conn, sql, seq):
    cur = conn.cursor()
    cur.executemany(sql, seq)
    return cur


def init_db():
    with get_db() as conn:
        columns = {row[1] for row in _exec(conn, "PRAGMA table_info(orders)")}
        # Earlier demo stored one product per order. Replace that schema.
        if "product_id" in columns:
            _exec(conn, "DROP TABLE IF EXISTS order_items")
            _exec(conn, "DROP TABLE orders")
        _exec(conn, 
            """
            CREATE TABLE IF NOT EXISTS orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                amount REAL NOT NULL,
                status TEXT NOT NULL,
                transaction_id TEXT,
                created_at TEXT NOT NULL
            )
            """
        )
        _exec(conn, 
            """
            CREATE TABLE IF NOT EXISTS order_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_id INTEGER NOT NULL,
                product_id TEXT NOT NULL,
                quantity INTEGER NOT NULL,
                unit_price REAL NOT NULL,
                FOREIGN KEY (order_id) REFERENCES orders(id)
            )
            """
        )


@app.get("/health")
def health():
    return jsonify({"status": "ok"})


@app.get("/api/products")
def list_products():
    items = [
        {"id": pid, **info}
        for pid, info in PRODUCTS.items()
    ]
    return jsonify(items)


def _items_for(conn, order_id: int) -> list[dict]:
    rows = _exec(conn, 
        "SELECT product_id, quantity, unit_price FROM order_items WHERE order_id = ?",
        (order_id,),
    ).fetchall()
    return [dict(row) for row in rows]


def _order_payload(conn, row) -> dict:
    return {
        "order_id": row["id"],
        "amount": row["amount"],
        "status": row["status"],
        "transaction_id": row["transaction_id"],
        "created_at": row["created_at"],
        "items": _items_for(conn, row["id"]),
    }


@app.get("/api/orders")
def list_orders():
    with get_db() as conn:
        rows = _exec(conn, 
            "SELECT id, amount, status, transaction_id, created_at FROM orders ORDER BY id DESC"
        ).fetchall()
        return jsonify([_order_payload(conn, row) for row in rows])


@app.post("/api/orders")
def create_order():
    """Confirm one order that can contain several products."""
    server_span = trace.get_current_span()
    with tracer.start_as_current_span("create_order") as span:
        data = request.get_json(silent=True) or {}
        items = data.get("items")
        if not isinstance(items, list) or not items:
            return jsonify({"error": "items must be a non-empty list"}), 400

        lines = []
        for item in items:
            product_id = item.get("product_id")
            quantity = item.get("quantity", 1)
            if product_id not in PRODUCTS:
                return jsonify({"error": f"unknown product_id: {product_id}"}), 400
            if not isinstance(quantity, int) or quantity < 1:
                return jsonify({"error": "quantity must be a positive integer"}), 400
            unit_price = PRODUCTS[product_id]["unit_price"]
            lines.append((product_id, quantity, unit_price))

        amount = round(sum(price * qty for _, qty, price in lines), 2)
        created_at = datetime.now(timezone.utc).isoformat()

        with get_db() as conn:
            cur = _exec(conn, 
                """
                INSERT INTO orders (amount, status, transaction_id, created_at)
                VALUES (?, 'confirmed', NULL, ?)
                """,
                (amount, created_at),
            )
            order_id = cur.lastrowid
            _execmany(conn, 
                """
                INSERT INTO order_items (order_id, product_id, quantity, unit_price)
                VALUES (?, ?, ?, ?)
                """,
                [(order_id, product_id, qty, price) for product_id, qty, price in lines],
            )
            row = _exec(conn, 
                "SELECT id, amount, status, transaction_id, created_at FROM orders WHERE id = ?",
                (order_id,),
            ).fetchone()
            payload = _order_payload(conn, row)

        product_ids = ",".join(product_id for product_id, _, _ in lines)
        for active in (server_span, span):
            active.set_attribute("order.id", order_id)
            active.set_attribute("order.product_ids", product_ids)
            active.set_attribute("order.item_count", len(lines))
            active.set_attribute("order.amount", amount)

        time.sleep(0.5)

        return jsonify(payload), 201


@app.post("/api/orders/<int:order_id>/pay")
def pay_order(order_id: int):
    """Charge a confirmed order via the payment microservice."""
    with get_db() as conn:
        row = _exec(conn, 
            "SELECT id, amount, status, transaction_id, created_at FROM orders WHERE id = ?",
            (order_id,),
        ).fetchone()

    if row is None:
        return jsonify({"error": "order not found"}), 404
    if row["status"] not in ("confirmed", "failed"):
        return jsonify(
            {"error": "order is not payable", "status": row["status"], "order_id": order_id}
        ), 400

    amount = row["amount"]

    try:
        pay_resp = requests.post(
            f"{PAYMENT_URL}/api/pay",
            json={"order_id": order_id, "amount": amount},
            timeout=5,
        )
        pay_resp.raise_for_status()
        payment = pay_resp.json()
    except (requests.RequestException, ValueError) as exc:
        with get_db() as conn:
            _exec(conn, 
                "UPDATE orders SET status = 'failed' WHERE id = ?",
                (order_id,),
            )
        return jsonify({"error": "payment failed", "detail": str(exc), "order_id": order_id}), 502

    status = payment.get("status", "failed")
    transaction_id = payment.get("transaction_id")

    with get_db() as conn:
        _exec(conn, 
            "UPDATE orders SET status = ?, transaction_id = ? WHERE id = ?",
            (status, transaction_id, order_id),
        )
        row = _exec(conn, 
            "SELECT id, amount, status, transaction_id, created_at FROM orders WHERE id = ?",
            (order_id,),
        ).fetchone()
        payload = _order_payload(conn, row)

    return jsonify(payload), 200


init_db()
instrument_flask(app)

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5001, debug=False)
