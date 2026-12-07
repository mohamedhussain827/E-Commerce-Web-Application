require('dotenv').config();
const express = require('express'), path = require('path');
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken');
const db = require('./db');
const app = express();
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const wrap = f => (req, res) => f(req, res).catch(e => { console.error(e); res.status(500).json({ error: 'Something went wrong on the server.' }); });
const auth = (req, res, next) => {
  try { req.user = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET); next(); }
  catch { res.status(401).json({ error: 'Please log in to continue.' }); }
};
const admin = (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Admins only.' });
const sign = u => jwt.sign({ id: u.id, name: u.name, role: u.role }, SECRET, { expiresIn: '7d' });
const session = u => ({ token: sign(u), user: { id: u.id, name: u.name, role: u.role } });
const parseId = raw => { const n = Number(raw); return Number.isInteger(n) && n > 0 ? n : null; };

// ---- Auth ----
app.post('/api/auth/register', wrap(async (req, res) => {
  const { name, email, password } = req.body;
  if (!String(name || '').trim() || !String(email || '').trim().includes('@') || !password || password.length < 6) {
    return res.status(400).json({ error: 'Name, email and a password of 6+ characters are required.' });
  }
  const hash = await bcrypt.hash(password, 10);
  try {
    res.json(session(await db.createUser(name.trim(), email.trim(), hash)));
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'That email is already registered.' });
    throw e;
  }
}));
app.post('/api/auth/login', wrap(async (req, res) => {
  const { email, password } = req.body;
  const user = await db.findUserByEmail(email || '');
  if (!user || !(await bcrypt.compare(password || '', user.password_hash))) return res.status(401).json({ error: 'Email or password is incorrect.' });
  res.json(session(user));
}));

// ---- Products (public read, admin write) ----
app.get('/api/products', wrap(async (req, res) => {
  const { q = '', category = '' } = req.query;
  res.json(await db.listProducts(q, category));
}));
const pFields = b => [String(b.name || '').trim(), String(b.description || ''), Number(b.price), Number(b.stock), String(b.category || 'General').trim() || 'General', String(b.emoji || '📦').trim() || '📦'];
const pValid = (a, b) => a[0] && b.price !== '' && b.price != null && b.stock !== '' && b.stock != null && Number.isFinite(a[2]) && a[2] >= 0 && Number.isInteger(a[3]) && a[3] >= 0;
app.post('/api/products', auth, admin, wrap(async (req, res) => {
  const a = pFields(req.body); if (!pValid(a, req.body)) return res.status(400).json({ error: 'Name, valid price and non-negative integer stock are required.' });
  res.json(await db.createProduct(a));
}));
app.put('/api/products/:id', auth, admin, wrap(async (req, res) => {
  const id = parseId(req.params.id); if (!id) return res.status(400).json({ error: 'Invalid product id.' });
  const a = pFields(req.body); if (!pValid(a, req.body)) return res.status(400).json({ error: 'Name, valid price and non-negative integer stock are required.' });
  const p = await db.updateProduct(id, a);
  p ? res.json(p) : res.status(404).json({ error: 'Product not found.' });
}));
app.delete('/api/products/:id', auth, admin, wrap(async (req, res) => {
  const id = parseId(req.params.id); if (!id) return res.status(400).json({ error: 'Invalid product id.' });
  await db.deleteProduct(id); res.json({ ok: true });
}));

// ---- Orders ----
app.post('/api/orders', auth, wrap(async (req, res) => {
  const { items, address } = req.body;
  if (!Array.isArray(items) || !items.length || !address || !address.trim()) return res.status(400).json({ error: 'Your cart and a delivery address are required.' });
  const merged = new Map();
  for (const i of items) {
    const pid = parseId(i.product_id), qty = Number(i.qty);
    if (!pid || !Number.isInteger(qty) || qty <= 0) return res.status(400).json({ error: 'Invalid item or quantity in cart.' });
    merged.set(pid, (merged.get(pid) || 0) + qty);
  }
  try {
    res.json(await db.createOrder(req.user.id, merged, address.trim()));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));
app.get('/api/orders', auth, wrap(async (req, res) => {
  res.json(await db.listOrders(req.user.role === 'admin', req.user.id));
}));
app.patch('/api/orders/:id/status', auth, admin, wrap(async (req, res) => {
  const id = parseId(req.params.id); if (!id) return res.status(400).json({ error: 'Invalid order id.' });
  const ok = ['Placed', 'Packed', 'Shipped', 'Delivered', 'Cancelled'];
  if (!ok.includes(req.body.status)) return res.status(400).json({ error: 'Invalid status.' });
  await db.updateOrderStatus(id, req.body.status); res.json({ ok: true });
}));

const PORT = process.env.PORT || 3000;
db.init().then(() => {
  app.listen(PORT, () => console.log(`Shopsmith (${db.mode}) running on http://localhost:${PORT}`));
}).catch(e => { console.error(e); process.exit(1); });
