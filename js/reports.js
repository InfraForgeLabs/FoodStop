async function loadReports() {
  const from = document.getElementById("fromDate").value;
  const to = document.getElementById("toDate").value;

  if (!from || !to) {
    alert("Select date range");
    return;
  }

  const res = await api(`/api/reports?from=${from}&to=${to}`);

  if (res.error) {
    alert(res.error);
    return;
  }

  renderSummary(res.summary);
  renderOrders(res.orders);
}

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
            <th>Time</th>
          </tr>
        </thead>
        <tbody id="ordersTable"></tbody>
      </table>
    </div>
  `;

  const table = document.getElementById("ordersTable");

  summary.orders?.forEach(o => {
    const row = `
      <tr>
        <td>${o.bill_number}</td>
        <td>${o.kot_number}</td>
        <td>₹${o.total_amount}</td>
        <td>${o.payment_type}</td>
        <td>${o.loyalty_applied ? "Yes" : "No"}</td>
        <td>${new Date(o.paid_at).toLocaleString()}</td>
      </tr>
    `;
    table.innerHTML += row;
  });
}
