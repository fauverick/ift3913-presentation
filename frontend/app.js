const ORDER_API = "http://localhost:5001";
const STORAGE_CONFIRMED = "demo-shop-confirmed-orders";

const PRODUCT_IMAGES = {
  macbook: "asset/laptop.jpg",
  iphone: "asset/iphone.webp",
  airpod: "asset/airpod.jpeg",
};

const productsEl = document.getElementById("products");
const catalogStatus = document.getElementById("catalog-status");
const catalogError = document.getElementById("catalog-error");
const badgeCart = document.getElementById("badge-cart");
const badgePay = document.getElementById("badge-pay");
const shopCartHint = document.getElementById("shop-cart-hint");
const shopCartCount = document.getElementById("shop-cart-count");
const createOrderBody = document.getElementById("create-order-body");
const btnCreateOrder = document.getElementById("btn-create-order");
const createOrderToast = document.getElementById("create-order-toast");
const gotoPayAfterCreate = document.getElementById("goto-pay-after-create");
const payBody = document.getElementById("pay-body");
const btnPay = document.getElementById("btn-pay");
const payToast = document.getElementById("pay-toast");

/** @type {Map<string, { product: object, quantity: number }>} */
const cart = new Map();
let catalog = [];
let confirming = false;
let paying = false;

function loadConfirmed() {
  try {
    const raw = sessionStorage.getItem(STORAGE_CONFIRMED);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveConfirmed(orders) {
  sessionStorage.setItem(STORAGE_CONFIRMED, JSON.stringify(orders));
}

let confirmedOrders = loadConfirmed();

function formatMoney(n) {
  return `$${n.toFixed(2)}`;
}

function imageFor(productId) {
  return PRODUCT_IMAGES[productId] || PRODUCT_IMAGES.macbook;
}

function productName(productId) {
  return catalog.find((p) => p.id === productId)?.name || productId;
}

function cartItemCount() {
  let n = 0;
  for (const { quantity } of cart.values()) n += quantity;
  return n;
}

function cartTotal() {
  let sum = 0;
  for (const { product, quantity } of cart.values()) sum += product.unit_price * quantity;
  return Math.round(sum * 100) / 100;
}

function confirmedTotal() {
  return confirmedOrders.reduce((s, o) => s + o.amount, 0);
}

function setBadge(el, count) {
  el.textContent = String(count);
  el.dataset.zero = count === 0 ? "true" : "false";
}

function showView(name) {
  document.querySelectorAll("[data-view]").forEach((section) => {
    section.hidden = section.dataset.view !== name;
  });
  document.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === name);
  });
}

document.querySelectorAll("[data-nav]").forEach((btn) => {
  btn.addEventListener("click", () => showView(btn.dataset.nav));
});
document.querySelectorAll("[data-goto]").forEach((btn) => {
  btn.addEventListener("click", () => showView(btn.dataset.goto));
});

function renderCatalog() {
  catalogStatus?.remove();
  productsEl.innerHTML = catalog
    .map(
      (p) => `
    <article class="product-card" data-id="${p.id}">
      <img src="${imageFor(p.id)}" alt="${p.name}" loading="lazy" />
      <div class="body">
        <h2>${p.name}</h2>
        <span class="price">${formatMoney(p.unit_price)}</span>
        <button type="button" class="btn btn-add" data-add="${p.id}">Add to cart</button>
      </div>
    </article>`
    )
    .join("");

  productsEl.querySelectorAll("[data-add]").forEach((btn) => {
    btn.addEventListener("click", () => addToCart(btn.dataset.add));
  });
}

function lineItemsHtml(entries, { editable }) {
  if (!entries.length) return `<p class="empty-state">Nothing here yet.</p>`;
  const busy = confirming || paying;
  const lines = entries
    .map(([id, data]) => {
      const product = data.product || catalog.find((p) => p.id === data.product_id);
      const qty = data.quantity;
      const unit = product?.unit_price ?? data.amount / qty;
      const name = product?.name || productName(id || data.product_id);
      const pid = id || data.product_id;
      const img = imageFor(pid);
      const qtyBlock = editable
        ? `<div class="qty-controls">
            <button type="button" data-qty-minus="${pid}" ${busy ? "disabled" : ""}>−</button>
            <span>${qty}</span>
            <button type="button" data-qty-plus="${pid}" ${busy ? "disabled" : ""}>+</button>
          </div>`
        : `<span class="meta">Qty ${qty}</span>`;
      return `
      <li class="line-item">
        <img src="${img}" alt="" />
        <div>
          <div class="name">${name}</div>
          <div class="meta">${formatMoney(unit)} · ${formatMoney(unit * qty)}</div>
        </div>
        ${qtyBlock}
      </li>`;
    })
    .join("");
  return `<ul class="line-list">${lines}</ul>`;
}

function bindQtyHandlers(root) {
  root.querySelectorAll("[data-qty-minus]").forEach((btn) => {
    btn.addEventListener("click", () => changeQty(btn.dataset.qtyMinus, -1));
  });
  root.querySelectorAll("[data-qty-plus]").forEach((btn) => {
    btn.addEventListener("click", () => changeQty(btn.dataset.qtyPlus, 1));
  });
}

function renderShop() {
  const n = cartItemCount();
  setBadge(badgeCart, n);
  shopCartHint.hidden = n === 0;
  shopCartCount.textContent = String(n);
}

function renderCreateOrderView() {
  renderShop();
  const entries = [...cart.entries()];
  if (entries.length === 0) {
    createOrderBody.innerHTML = `<p class="empty-state">Your cart is empty. Add products from <strong>Shop</strong>.</p>`;
    btnCreateOrder.disabled = true;
    btnCreateOrder.textContent = "Create order";
    return;
  }

  createOrderBody.innerHTML = `
    ${lineItemsHtml(entries, { editable: true })}
    <div class="total-row"><span>Total</span><strong>${formatMoney(cartTotal())}</strong></div>`;
  bindQtyHandlers(createOrderBody);

  btnCreateOrder.disabled = confirming;
  btnCreateOrder.textContent = confirming
    ? "Creating…"
    : `Create order (${cartItemCount()} items)`;
  if (confirming) {
    btnCreateOrder.innerHTML = `<span class="spinner"></span> Creating…`;
  }
}

function renderPayView() {
  setBadge(badgePay, confirmedOrders.length);

  if (confirmedOrders.length === 0) {
    payBody.innerHTML = `<p class="empty-state">No confirmed orders. Use <strong>Create order</strong> first.</p>`;
    btnPay.disabled = true;
    btnPay.textContent = "Pay";
    return;
  }

  const blocks = confirmedOrders
    .map((order) => {
      const lines = (order.items || []).map((item) => [
        item.product_id,
        {
          product_id: item.product_id,
          quantity: item.quantity,
          amount: item.unit_price * item.quantity,
        },
      ]);
      return `
        <p class="meta" style="margin:0.75rem 0 0;color:var(--muted);font-size:0.8rem">Order #${order.order_id}</p>
        ${lineItemsHtml(lines, { editable: false })}`;
    })
    .join("");
  payBody.innerHTML = `
    ${blocks}
    <div class="total-row"><span>Total due</span><strong>${formatMoney(confirmedTotal())}</strong></div>`;

  btnPay.disabled = paying;
  if (paying) {
    btnPay.innerHTML = `<span class="spinner"></span> Processing payment…`;
  } else {
    btnPay.textContent = `Pay ${formatMoney(confirmedTotal())}`;
  }
}

function renderAll() {
  renderShop();
  renderCreateOrderView();
  renderPayView();
}

function addToCart(productId) {
  const product = catalog.find((p) => p.id === productId);
  if (!product) return;
  const existing = cart.get(productId);
  if (existing) existing.quantity += 1;
  else cart.set(productId, { product, quantity: 1 });
  renderAll();
}

function changeQty(productId, delta) {
  if (confirming || paying) return;
  const entry = cart.get(productId);
  if (!entry) return;
  entry.quantity += delta;
  if (entry.quantity <= 0) cart.delete(productId);
  renderAll();
}

function showToast(el, ok, text) {
  el.hidden = false;
  el.className = `toast ${ok ? "ok" : "err"}`;
  el.textContent = text;
}

btnCreateOrder.addEventListener("click", async () => {
  if (cart.size === 0 || confirming) return;
  confirming = true;
  createOrderToast.hidden = true;
  gotoPayAfterCreate.hidden = true;
  renderCreateOrderView();

  const items = [...cart.entries()].map(([productId, { quantity }]) => ({
    product_id: productId,
    quantity,
  }));

  try {
    const res = await fetch(`${ORDER_API}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    });
    const data = await res.json();
    confirming = false;
    if (!res.ok || data.status !== "confirmed") {
      showToast(createOrderToast, false, data.error || `HTTP ${res.status}`);
    } else {
      cart.clear();
      confirmedOrders.push(data);
      saveConfirmed(confirmedOrders);
      const names = data.items
        .map((item) => `${productName(item.product_id)} ×${item.quantity}`)
        .join(", ");
      showToast(createOrderToast, true, `Created order #${data.order_id}: ${names}`);
      gotoPayAfterCreate.hidden = false;
    }
  } catch (err) {
    confirming = false;
    showToast(createOrderToast, false, err.message);
  }
  renderAll();
});

btnPay.addEventListener("click", async () => {
  if (!confirmedOrders.length || paying) return;
  paying = true;
  payToast.hidden = true;
  renderPayView();

  const toPay = [...confirmedOrders];
  const ok = [];
  const fail = [];

  for (const order of toPay) {
    try {
      const res = await fetch(`${ORDER_API}/api/orders/${order.order_id}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await res.json();
      if (!res.ok || data.status !== "paid") {
        fail.push(`#${order.order_id}: ${data.error || res.status}`);
      } else {
        ok.push(data);
      }
    } catch (err) {
      fail.push(`#${order.order_id}: ${err.message}`);
    }
  }

  paying = false;
  const paidIds = new Set(ok.map((o) => o.order_id));
  confirmedOrders = confirmedOrders.filter((o) => !paidIds.has(o.order_id));
  saveConfirmed(confirmedOrders);

  if (ok.length && !fail.length) {
    showToast(
      payToast,
      true,
      `Paid ${ok.length} order(s). Transaction(s): ${ok.map((o) => o.transaction_id).join(", ")}. Check Jaeger.`
    );
  } else if (ok.length) {
    showToast(payToast, false, `Partial success. Failed: ${fail.join("; ")}`);
  } else {
    showToast(payToast, false, fail.join("; ") || "Payment failed.");
  }
  renderAll();
});

async function loadCatalog() {
  try {
    const res = await fetch(`${ORDER_API}/api/products`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    catalog = await res.json();
    if (!catalog.length) throw new Error("No products");
    catalogError.hidden = true;
    renderCatalog();
    renderAll();
  } catch (err) {
    productsEl.innerHTML = "";
    catalogError.hidden = false;
    catalogError.textContent = `Could not load products. ${err.message}`;
    console.error(err);
  }
}

loadCatalog();
