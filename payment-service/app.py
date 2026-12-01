import os
import sys
import time
import uuid

from flask import Flask, jsonify, request

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from shared.telemetry import instrument_flask, setup_telemetry

setup_telemetry()
app = Flask(__name__)
instrument_flask(app)


@app.get("/health")
def health():
    return jsonify({"status": "ok"})


@app.post("/api/pay")
def pay():
    data = request.get_json(silent=True) or {}
    order_id = data.get("order_id")
    amount = data.get("amount")

    if order_id is None or amount is None:
        return jsonify({"error": "order_id and amount are required"}), 400

    time.sleep(2)
    transaction_id = f"txn-{uuid.uuid4().hex[:12]}"
    return jsonify(
        {
            "status": "paid",
            "order_id": order_id,
            "amount": amount,
            "transaction_id": transaction_id,
        }
    )


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5002, debug=False)
