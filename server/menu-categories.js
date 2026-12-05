export const defaultMenuCategories = ["Coffee", "Food", "Snacks & Desserts"];

export class MenuCategoryError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function normalizeMenuCategoryName(value) {
  if (typeof value !== "string") throw new MenuCategoryError(400, "Enter a category name.");
  const name = value.trim();
  if (!name) throw new MenuCategoryError(400, "Enter a category name.");
  if (name.length > 30) throw new MenuCategoryError(400, "Category names must be 30 characters or fewer.");
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new MenuCategoryError(400, "Category names cannot contain control characters.");
  return name;
}

export async function listMenuCategories(db) {
  const rows = await db.prepare(`
    SELECT c.id,c.name,c.sort_order AS sortOrder,
      COUNT(m.id) AS itemCount,
      SUM(CASE WHEN m.available=1 THEN 1 ELSE 0 END) AS availableCount
    FROM menu_categories c
    LEFT JOIN menu_items m ON LOWER(m.category)=LOWER(c.name)
    GROUP BY c.id,c.name,c.sort_order
    ORDER BY c.sort_order,c.id
  `).all();
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    sortOrder: Number(row.sortOrder),
    itemCount: Number(row.itemCount),
    availableCount: Number(row.availableCount || 0),
  }));
}

export async function menuCategoryExists(db, name) {
  return Boolean(await db.prepare("SELECT 1 FROM menu_categories WHERE LOWER(name)=LOWER(?)").get(name));
}

export async function createMenuCategory(db, value) {
  const name = normalizeMenuCategoryName(value);
  const duplicate = await db.prepare("SELECT 1 FROM menu_categories WHERE LOWER(name)=LOWER(?)").get(name);
  if (duplicate) throw new MenuCategoryError(409, "A category with that name already exists.");
  const nextOrder = await db.prepare("SELECT COALESCE(MAX(sort_order),-1)+1 AS value FROM menu_categories").get();
  try {
    await db.prepare("INSERT INTO menu_categories (name,sort_order) VALUES (?,?)").run(name, Number(nextOrder.value));
  } catch (error) {
    if (error?.code === "23505" || /unique constraint/i.test(error?.message || "")) {
      throw new MenuCategoryError(409, "A category with that name already exists.");
    }
    throw error;
  }
  return (await listMenuCategories(db)).find((category) => category.name === name);
}

export async function deleteMenuCategory(db, rawId) {
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id < 1) throw new MenuCategoryError(400, "Choose a valid category.");
  const category = await db.prepare("SELECT id,name FROM menu_categories WHERE id=?").get(id);
  if (!category) throw new MenuCategoryError(404, "Category not found.");
  const count = await db.prepare("SELECT COUNT(*) AS count FROM menu_items WHERE LOWER(category)=LOWER(?)").get(category.name);
  if (Number(count.count) > 0) {
    const itemCount = Number(count.count);
    throw new MenuCategoryError(409, `${itemCount} ${itemCount === 1 ? "item uses" : "items use"} this category. Move or delete those items first.`);
  }
  const result = await db.prepare(`
    DELETE FROM menu_categories
    WHERE id=? AND NOT EXISTS (SELECT 1 FROM menu_items WHERE LOWER(category)=LOWER(?))
  `).run(id, category.name);
  if (!result.changes) throw new MenuCategoryError(409, "This category is now in use. Move or delete its items first.");
  return { ok: true };
}

export async function seedMenuCategories(db) {
  const flag = "menu-categories-v1";
  if (await db.prepare("SELECT 1 FROM app_seed_flags WHERE flag=?").get(flag)) return;
  const existing = await db.prepare("SELECT category FROM menu_items GROUP BY category ORDER BY MIN(id)").all();
  const names = [...defaultMenuCategories, ...existing.map((row) => row.category)];
  const seen = new Set();
  let sortOrder = 0;
  for (const value of names) {
    if (typeof value !== "string" || !value.trim() || seen.has(value.toLowerCase())) continue;
    seen.add(value.toLowerCase());
    await db.prepare("INSERT INTO menu_categories (name,sort_order) VALUES (?,?) ON CONFLICT DO NOTHING").run(value.trim(), sortOrder);
    sortOrder += 1;
  }
  await db.prepare("INSERT INTO app_seed_flags (flag) VALUES (?) ON CONFLICT DO NOTHING").run(flag);
}
