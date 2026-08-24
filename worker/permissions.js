export const rolePermissions = {

  admin: [
    "billing",
    "menu",
    "kot",
    "reports",
    "wallet",
    "inventory_view",
    "inventory_edit",
    "recipes",
    "settings",
    "loyalty",
    "growth",
    "users",
    "qr"
  ],

  management: [
    "billing",
    "menu",
    "reports",
    "wallet",
    "inventory_view",
    "loyalty",
    "growth",
    "qr"
  ],

  chef: [
    "kot",
    "recipes",
    "inventory_view",
    "inventory_edit"
  ],

  accountant: [
    "reports",
    "wallet",
    "inventory_view"
  ],

  captain: [
    "billing",
    "kot",
    "menu"
  ],

  waiter: [
    "billing"
  ]

};
