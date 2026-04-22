export const rolePermissions = {
  admin: [
    "billing",
    "menu", "kot", "reports",
    "inventory_view", "inventory_edit",
    "recipes", "settings", "loyalty", "users", "qr"
  ],

  management: [
    "billing",
    "menu", "reports",
    "inventory_view",
    "loyalty", "qr"
  ],

  chef: [
    "kot",
    "recipes",
    "inventory_view",
    "inventory_edit"
  ],

  accountant: [
    "reports",
    "inventory_view"
  ],

  captain: ["billing", "kot", "menu"],
  waiter: ["billing"]
};
