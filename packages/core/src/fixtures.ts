import type { Catalog } from "./catalog.js";
import type { Recipe } from "./recipe.js";
import type { VatConfig } from "./vat.js";

/** Jeu de données de démonstration (burgers/frites/boissons, prix en FCFA). Utilisé par les tests. */
export const demoVat: VatConfig = { mode: "optional", defaultRateBp: 1800, priceMode: "TTC" };

export const demoRecipes: Map<string, Recipe> = new Map(
  (
    [
      {
        id: "r-sauce",
        portions: 10,
        lines: [{ stockItemId: "mayo", qty: 200 }],
      },
      {
        id: "r-burger",
        lines: [
          { stockItemId: "bread", qty: 1, critical: true },
          { stockItemId: "patty", qty: 100, yieldPct: 70, critical: true },
          { stockItemId: "onion", qty: 10 },
          { subRecipeId: "r-sauce", qty: 1 },
        ],
      },
      { id: "r-fries-s", lines: [{ stockItemId: "fries", qty: 150, critical: true }] },
      { id: "r-fries-l", lines: [{ stockItemId: "fries", qty: 250, critical: true }] },
    ] as Recipe[]
  ).map((r) => [r.id, r]),
);

export function demoCatalog(): Catalog {
  const ch = ["counter", "phone", "delivery"] as const;
  return {
    version: 1,
    categories: [
      { id: "c-food", name: "Nourriture", parentId: null, sort: 1 },
      { id: "c-burgers", name: "Burgers", parentId: "c-food", sort: 1, defaults: { prepStation: "grill" } },
      { id: "c-sides", name: "Accompagnements", parentId: "c-food", sort: 2, defaults: { prepStation: "friture" } },
      { id: "c-drinks", name: "Boissons", parentId: null, sort: 2, defaults: { prepStation: "boissons" } },
      { id: "c-sup", name: "Suppléments", parentId: null, sort: 3 },
      { id: "c-menus", name: "Menus", parentId: null, sort: 4 },
    ],
    items: [
      {
        id: "burger",
        name: "Hamburger",
        type: "prepared",
        family: "food",
        categoryId: "c-burgers",
        price: 1700,
        channels: [...ch],
        status: "active",
        recipeId: "r-burger",
        modifierGroups: [
          {
            id: "g-retraits",
            name: "Retraits",
            min: 0,
            max: 2,
            options: [
              { id: "no-onion", name: "oignon", kind: "remove", priceDelta: 0, stock: [{ stockItemId: "onion", qty: 10 }] },
              { id: "extra-sauce", name: "Sauce en plus", kind: "add", priceDelta: 100, stock: [{ stockItemId: "mayo", qty: 20 }] },
            ],
          },
        ],
        allowedSupplements: [{ itemId: "cheese", maxQty: 3, includedInMenu: true }],
      },
      {
        id: "fries",
        name: "Frites",
        type: "prepared",
        family: "side",
        categoryId: "c-sides",
        price: 500,
        channels: [...ch],
        status: "active",
        variants: [
          { id: "s", name: "Petite", price: 500, recipeId: "r-fries-s" },
          { id: "l", name: "Grande", price: 800, recipeId: "r-fries-l" },
        ],
      },
      { id: "coca", name: "Coca-Cola 33cl", type: "resold", family: "drink", categoryId: "c-drinks", price: 600, channels: [...ch], status: "active", stockItemId: "cola-can" },
      { id: "fanta", name: "Fanta 33cl", type: "resold", family: "drink", categoryId: "c-drinks", price: 600, channels: [...ch], status: "active", stockItemId: "fanta-can" },
      { id: "cheese", name: "Fromage", type: "supplement", family: "supplement", categoryId: "c-sup", price: 300, channels: [...ch], status: "active", stockItemId: "cheese-slice" },
      {
        id: "menu-burger",
        name: "Menu Burger",
        type: "menu",
        family: "menu",
        categoryId: "c-menus",
        price: 2000,
        channels: [...ch],
        status: "active",
        slots: [
          { id: "main", name: "Burger", options: [{ itemId: "burger", surcharge: 0 }] },
          { id: "drink", name: "Boisson", options: [{ itemId: "coca", surcharge: 0 }, { itemId: "fanta", surcharge: 0 }] },
        ],
        allowedSupplements: [{ itemId: "cheese", maxQty: 2, includedInMenu: false }],
      },
    ],
  };
}
