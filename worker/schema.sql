-- =========================
-- LOCATIONS (1 admin per location)
-- =========================
CREATE TABLE locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_name TEXT NOT NULL,
  admin_username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  latitude REAL,
  longitude REAL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- =========================
-- ORDERS
-- =========================
CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_id INTEGER NOT NULL,
  kot_number INTEGER,
  bill_number INTEGER,
  status TEXT DEFAULT 'pending', -- pending / paid / cancelled
  total_amount REAL DEFAULT 0,
  payment_type TEXT,
  loyalty_applied INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  paid_at DATETIME,
  FOREIGN KEY(location_id) REFERENCES locations(id)
);

-- =========================
-- ORDER ITEMS
-- =========================
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER,
  item_name TEXT,
  quantity INTEGER,
  price REAL,
  FOREIGN KEY(order_id) REFERENCES orders(id)
);

-- =========================
-- LOYALTY (GLOBAL)
-- =========================
CREATE TABLE loyalty_customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mobile TEXT UNIQUE,
  name TEXT,
  visits INTEGER DEFAULT 0,
  reward_code TEXT,
  reward_status TEXT DEFAULT 'active'
);


CREATE TABLE menu_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_id INTEGER NOT NULL,
  item_name TEXT NOT NULL,
  price REAL NOT NULL,
  is_active INTEGER DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_menu_location ON menu_items(location_id);

-- =========================
-- INDEXES FOR PERFORMANCE
-- =========================
CREATE INDEX idx_orders_location ON orders(location_id);
CREATE INDEX idx_orders_paid_at ON orders(paid_at);
CREATE INDEX idx_loyalty_mobile ON loyalty_customers(mobile);

