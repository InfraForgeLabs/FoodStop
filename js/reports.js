async function loadReports() {
  const from = document.getElementById("fromDate").value;
  const to = document.getElementById("toDate").value;

  if (!from || !to) {
    alert("Select date range");
    return;
  }

  const res = await api(`/api/reports?from=${from}&to=${to}`);

  if (!res || res.error) {
    alert(res?.error || "Failed to load report");
    return;
  }

  renderSummary(res.summary);
  renderOrders(res.orders);
}

// =====================
// RENDER SUMMARY
// =====================
function renderSummary(summary) {

  const div = document.getElementById("reportData");

  div.innerHTML = `
    <div class="card">
      <h3>Summary</h3>
      <p>Total Orders: ${summary.total_orders || 0}</p>
      <p>Total Sales: ₹${summary.total_sales || 0}</p>
      <p>Cash: ₹${summary.cash_total || 0}</p>
      <p>UPI: ₹${summary.upi_total || 0}</p>
      <p>Loyalty Used: ${summary.loyalty_used || 0}</p>
    </div>

    <div class="card">
      <h3>Orders</h3>
      <table class="table">
        <thead>
          <tr>
            <th>Bill #</th>
            <th>KOT #</th>
            <th>Amount</th>
            <th>Payment</th>
            <th>Loyalty</th>
            <th>Time (IST)</th>
          </tr>
        </thead>
        <tbody id="ordersTable"></tbody>
      </table>
    </div>
  `;
}

// =====================
// RENDER ORDERS
// =====================
function renderOrders(orders) {

  const table = document.getElementById("ordersTable");
  if (!table) return;

  table.innerHTML = "";

  orders?.forEach(o => {

    let paidTime = "";

    if (o.paid_at) {

      // Convert "2026-03-02 16:18:00"
      // to      "2026-03-02T16:18:00Z"

      const utcString =
        o.paid_at.replace(" ", "T") + "Z";

      paidTime = new Date(utcString)
        .toLocaleString("en-IN", {
          timeZone: "Asia/Kolkata",
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: true
        });
    }

    const row = `
      <tr>
        <td>${o.bill_number}</td>
        <td>${o.kot_number}</td>
        <td>₹${o.total_amount}</td>
        <td>${o.payment_type}</td>
        <td>${o.loyalty_discount > 0 ? "Yes" : "No"}</td>
        <td>${paidTime}</td>
      </tr>
    `;

    table.innerHTML += row;
  });
}
