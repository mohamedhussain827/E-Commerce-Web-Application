const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const hasPg = Boolean(process.env.DATABASE_URL);

function parseSampleProducts() {
  const sql = fs.readFileSync(path.join(__dirname, 'sample_products.sql'), 'utf8');
  return [...sql.matchAll(/\('([^']*)','([^']*)',([0-9.]+),([0-9]+),'([^']*)','([^']*)'\)/g)]
    .map(m => [m[1], m[2], Number(m[3]), Number(m[4]), m[5], m[6]]);
}

function createPgDb() {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const toProduct = p => p && { ...p, price: Number(p.price) };

  return {
    mode: 'postgres',
    async init() {},
    async seed() {
      await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
      const hash = await bcrypt.hash('admin123', 10);
      await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES('Admin','admin@shop.com',$1,'admin') ON CONFLICT (email) DO NOTHING", [hash]);
      await pool.query(fs.readFileSync(path.join(__dirname, 'sample_products.sql'), 'utf8'));
    },
    async close() { await pool.end(); },
    async createUser(name, email, hash) {
      const { rows } = await pool.query('INSERT INTO users(name,email,password_hash) VALUES($1,lower($2),$3) RETURNING *', [name, email, hash]);
      return rows[0];
    },
    async findUserByEmail(email) {
      const { rows } = await pool.query('SELECT * FROM users WHERE email=lower($1)', [email]);
      return rows[0] || null;
    },
    async listProducts(q, category) {
      const { rows } = await pool.query(
        "SELECT * FROM products WHERE (name ILIKE $1 OR description ILIKE $1) AND ($2='' OR category=$2) ORDER BY id DESC",
        ['%' + q + '%', category]
      );
      return rows.map(toProduct);
    },
    async createProduct(a) {
      const { rows } = await pool.query('INSERT INTO products(name,description,price,stock,category,emoji) VALUES($1,$2,$3,$4,$5,$6) RETURNING *', a);
      return toProduct(rows[0]);
    },
    async updateProduct(id, a) {
      const { rows } = await pool.query('UPDATE products SET name=$1,description=$2,price=$3,stock=$4,category=$5,emoji=$6 WHERE id=$7 RETURNING *', [...a, id]);
      return toProduct(rows[0] || null);
    },
    async deleteProduct(id) {
      await pool.query('DELETE FROM products WHERE id=$1', [id]);
    },
    async createOrder(userId, merged, address) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        let total = 0;
        const lines = [];
        for (const [pid, qty] of merged) {
          const { rows } = await c.query('SELECT * FROM products WHERE id=$1 FOR UPDATE', [pid]);
          const p = rows[0];
          if (!p || p.stock < qty) throw new Error(`Not enough stock for ${p ? p.name : 'an item in your cart'}.`);
          total += Number(p.price) * qty;
          lines.push([p, qty]);
        }
        const o = await c.query('INSERT INTO orders(user_id,total,address) VALUES($1,$2,$3) RETURNING id', [userId, total.toFixed(2), address]);
        for (const [p, qty] of lines) {
          await c.query('INSERT INTO order_items(order_id,product_id,name,price,qty) VALUES($1,$2,$3,$4,$5)', [o.rows[0].id, p.id, p.name, p.price, qty]);
          await c.query('UPDATE products SET stock=stock-$1 WHERE id=$2', [qty, p.id]);
        }
        await c.query('COMMIT');
        return { id: o.rows[0].id, total };
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    },
    async listOrders(isAdmin, userId) {
      const { rows } = await pool.query(`
        SELECT o.id,o.total,o.address,o.status,o.created_at,u.name AS customer,
          COALESCE((SELECT json_agg(json_build_object('name',name,'price',price,'qty',qty)) FROM order_items WHERE order_id=o.id), '[]'::json) AS items
        FROM orders o JOIN users u ON u.id=o.user_id
        WHERE ($1 OR o.user_id=$2) ORDER BY o.id DESC`, [isAdmin, userId]);
      return rows.map(o => ({ ...o, total: Number(o.total) }));
    },
    async updateOrderStatus(id, status) {
      await pool.query('UPDATE orders SET status=$1 WHERE id=$2', [status, id]);
    }
  };
}

function createSqliteDb() {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(__dirname, 'shopsmith.db'));
  db.exec('PRAGMA foreign_keys = ON;');
  const toProduct = p => p && { ...p, price: Number(p.price) };

  const ensureSchema = () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        price REAL NOT NULL CHECK (price >= 0),
        stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
        category TEXT DEFAULT 'General',
        emoji TEXT DEFAULT '📦',
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id),
        total REAL NOT NULL,
        address TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Placed' CHECK (status IN ('Placed','Packed','Shipped','Delivered','Cancelled')),
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS order_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        price REAL NOT NULL,
        qty INTEGER NOT NULL CHECK (qty > 0)
      );
    `);
  };

  const seedData = async () => {
    ensureSchema();
    const hash = await bcrypt.hash('admin123', 10);
    db.prepare("INSERT OR IGNORE INTO users(name,email,password_hash,role) VALUES('Admin','admin@shop.com',?,'admin')").run(hash);
    const exists = db.prepare('SELECT 1 FROM products WHERE name = ?');
    const insert = db.prepare('INSERT INTO products(name,description,price,stock,category,emoji) VALUES(?,?,?,?,?,?)');
    for (const row of parseSampleProducts()) {
      if (!exists.get(row[0])) insert.run(...row);
    }
  };

  return {
    mode: 'sqlite',
    async init() { await seedData(); },
    async seed() { await seedData(); },
    async close() { db.close(); },
    async createUser(name, email, hash) {
      try {
        return db.prepare('INSERT INTO users(name,email,password_hash) VALUES(?,lower(?),?) RETURNING *').get(name, email, hash);
      } catch (e) {
        if (/UNIQUE/i.test(e.message) || e.errcode === 2067) {
          const err = new Error('Duplicate email');
          err.code = '23505';
          throw err;
        }
        throw e;
      }
    },
    async findUserByEmail(email) {
      return db.prepare('SELECT * FROM users WHERE email=lower(?)').get(email) || null;
    },
    async listProducts(q, category) {
      const like = '%' + q + '%';
      return db.prepare(
        "SELECT * FROM products WHERE (lower(name) LIKE lower(?) OR lower(description) LIKE lower(?)) AND (?='' OR category=?) ORDER BY id DESC"
      ).all(like, like, category, category).map(toProduct);
    },
    async createProduct(a) {
      return toProduct(db.prepare('INSERT INTO products(name,description,price,stock,category,emoji) VALUES(?,?,?,?,?,?) RETURNING *').get(...a));
    },
    async updateProduct(id, a) {
      return toProduct(db.prepare('UPDATE products SET name=?,description=?,price=?,stock=?,category=?,emoji=? WHERE id=? RETURNING *').get(...a, id) || null);
    },
    async deleteProduct(id) {
      db.prepare('DELETE FROM products WHERE id=?').run(id);
    },
    async createOrder(userId, merged, address) {
      db.exec('BEGIN IMMEDIATE');
      try {
        let total = 0;
        const lines = [];
        const getP = db.prepare('SELECT * FROM products WHERE id=?');
        for (const [pid, qty] of merged) {
          const p = getP.get(pid);
          if (!p || p.stock < qty) throw new Error(`Not enough stock for ${p ? p.name : 'an item in your cart'}.`);
          total += Number(p.price) * qty;
          lines.push([p, qty]);
        }
        const o = db.prepare('INSERT INTO orders(user_id,total,address) VALUES(?,?,?) RETURNING id').get(userId, Number(total.toFixed(2)), address);
        const insItem = db.prepare('INSERT INTO order_items(order_id,product_id,name,price,qty) VALUES(?,?,?,?,?)');
        const decStock = db.prepare('UPDATE products SET stock=stock-? WHERE id=?');
        for (const [p, qty] of lines) {
          insItem.run(o.id, p.id, p.name, p.price, qty);
          decStock.run(qty, p.id);
        }
        db.exec('COMMIT');
        return { id: o.id, total };
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    async listOrders(isAdmin, userId) {
      const orders = db.prepare(`
        SELECT o.id,o.total,o.address,o.status,o.created_at,u.name AS customer
        FROM orders o JOIN users u ON u.id=o.user_id
        WHERE (? OR o.user_id=?) ORDER BY o.id DESC
      `).all(isAdmin ? 1 : 0, userId);
      const getItems = db.prepare('SELECT name,price,qty FROM order_items WHERE order_id=?');
      return orders.map(o => ({
        ...o,
        total: Number(o.total),
        items: getItems.all(o.id).map(i => ({ ...i, price: Number(i.price) }))
      }));
    },
    async updateOrderStatus(id, status) {
      db.prepare('UPDATE orders SET status=? WHERE id=?').run(status, id);
    }
  };
}

module.exports = hasPg ? createPgDb() : createSqliteDb();
