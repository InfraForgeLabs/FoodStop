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
      <p>Total Sales: ₹${Number(summary.total_sales || 0).toFixed(2)}</p>
      <p>Cash: ₹${Number(summary.cash_total || 0).toFixed(2)}</p>
      <p>UPI: ₹${Number(summary.upi_total || 0).toFixed(2)}</p>
      <p>Loyalty Used: ${summary.loyalty_used || 0}</p>
      <p>Loyalty Discount Total: ₹${Number(summary.total_loyalty_discount || 0).toFixed(2)}</p>
      <p>Promo Used: ${summary.promo_used || 0}</p>
      <p>Promo Discount Total: ₹${Number(summary.total_promo_discount || 0).toFixed(2)}</p>

      

      <hr style="margin:12px 0;border-color:#2c2c2c;">

      <p><strong>Total Food Cost:</strong> ₹${Number(summary.total_food_cost || 0).toFixed(2)}</p>
      <p><strong>Gross Profit:</strong> ₹${Number(summary.gross_profit || 0).toFixed(2)}</p>
      <p><strong>Food Cost %:</strong> ${summary.food_cost_percent || 0}%</p>
      <p><strong>Gross Margin %:</strong> ${summary.gross_margin_percent || 0}%</p>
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
            <th>Promo</th>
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

      // Since DB now stores IST directly,
      // we DO NOT add "Z" or force timezone conversion

      paidTime = new Date(
        o.paid_at.replace(" ", "T")
      ).toLocaleString("en-IN", {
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
        <td>₹${Number(o.total_amount || 0).toFixed(2)}</td>
        <td>${o.payment_type}</td>
        <td>${o.loyalty_discount > 0 ? "Yes" : "No"}</td>
        <td>${o.promo_discount > 0 ? "Yes" : "No"}</td>
        <td>${paidTime}</td>
      </tr>
    `;

    table.innerHTML += row;
  });
}
