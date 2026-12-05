import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import {
  createMenuCategory,
  defaultMenuCategories,
  deleteMenuCategory,
  listMenuCategories,
  MenuCategoryError,
  menuCategoryExists,
  normalizeMenuCategoryName,
  seedMenuCategories,
} from "./menu-categories.js";

function createDb() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE app_seed_flags (flag TEXT PRIMARY KEY);
    CREATE TABLE menu_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      sort_order INTEGER NOT NULL
    );
    CREATE TABLE menu_items (id INTEGER PRIMARY KEY, name TEXT, category TEXT NOT NULL, available INTEGER NOT NULL DEFAULT 1);
  `);
  return db;
}

test("category names are trimmed and bounded", () => {
  assert.equal(normalizeMenuCategoryName("  Brunch  "), "Brunch");
  assert.throws(() => normalizeMenuCategoryName("  "), /Enter a category name/);
  assert.throws(() => normalizeMenuCategoryName("x".repeat(31)), /30 characters/);
});

test("category seeding preserves the legacy order and includes existing product categories", async () => {
  const db = createDb();
  db.prepare("INSERT INTO menu_items (id,name,category) VALUES (1,'Old item','Beverages')").run();

  await seedMenuCategories(db);
  await seedMenuCategories(db);

  const categories = await listMenuCategories(db);
  assert.deepEqual(categories.map(({ name }) => name), [...defaultMenuCategories, "Beverages"]);
  db.close();
});

test("category creation trims names, appends order, and rejects case-insensitive duplicates", async () => {
  const db = createDb();
  await seedMenuCategories(db);
  const created = await createMenuCategory(db, "  Brunch ");
  assert.equal(created.name, "Brunch");
  assert.equal(created.sortOrder, 3);
  await assert.rejects(createMenuCategory(db, " brunch "), (error) => error instanceof MenuCategoryError && error.status === 409);
  db.close();
});

test("category deletion blocks categories with items and deletes empty categories", async () => {
  const db = createDb();
  await seedMenuCategories(db);
  const category = await createMenuCategory(db, "Brunch");
  db.prepare("INSERT INTO menu_items (name,category) VALUES ('Egg toast','Brunch')").run();
  await assert.rejects(deleteMenuCategory(db, category.id), (error) => error instanceof MenuCategoryError && error.status === 409 && /1 item uses/.test(error.message));
  db.prepare("DELETE FROM menu_items WHERE category='Brunch'").run();
  assert.deepEqual(await deleteMenuCategory(db, category.id), { ok: true });
  assert.equal((await listMenuCategories(db)).some(({ name }) => name === "Brunch"), false);
  db.close();
});

test("category list reports total and available item counts", async () => {
  const db = createDb();
  await seedMenuCategories(db);
  db.prepare("INSERT INTO menu_items (name,category,available) VALUES ('Latte','Coffee',1),('Tea','Coffee',0)").run();
  const categories = await listMenuCategories(db);
  assert.deepEqual(
    categories.find(({ name }) => name === "Coffee"),
    { id: 1, name: "Coffee", sortOrder: 0, itemCount: 2, availableCount: 1 },
  );
  db.close();
});

test("legacy categories differing only by case remain counted and cannot be deleted", async () => {
  const db = createDb();
  db.prepare("INSERT INTO menu_items (name,category) VALUES ('Legacy tea','coffee')").run();
  await seedMenuCategories(db);

  const categories = await listMenuCategories(db);
  assert.equal(categories.find(({ name }) => name === "Coffee")?.itemCount, 1);
  assert.equal(await menuCategoryExists(db, "COFFEE"), true);
  await assert.rejects(
    deleteMenuCategory(db, categories.find(({ name }) => name === "Coffee").id),
    (error) => error instanceof MenuCategoryError && error.status === 409 && /1 item uses/.test(error.message),
  );
  db.close();
});
