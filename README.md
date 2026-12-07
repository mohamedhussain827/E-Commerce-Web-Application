# Shopsmith – E-Commerce Web Application

Full-stack online store: product catalog, cart, checkout, login with Admin/User roles, REST APIs, PostgreSQL.

## Run it
- **Quick local start (built-in SQLite):**
  1. `npm install`
  2. `npm start` → open http://localhost:3000 (auto-creates `shopsmith.db` and seeds sample products + admin user)
- **PostgreSQL mode:**
  1. Install Node.js 18+ and PostgreSQL. Create a database: `createdb shopsmith`
  2. `npm install`
  3. Copy `.env.example` to `.env` and set `DATABASE_URL` and `JWT_SECRET`
  4. `npm run seed`   (creates tables, sample products, and the admin account)
  5. `npm start`  → open http://localhost:3000

Admin login: `admin@shop.com` / `admin123` (change it after first login). New sign-ups get the `user` role.

## Features
- Catalog with search and category filter; add to cart, quantity controls (cart persists in the browser)
- Checkout creates an order in a DB transaction: stock is locked, checked and reduced; prices are read from the database, not the browser
- JWT auth (bcrypt-hashed passwords); role-based access: Admin manages products and order status, User sees own orders only

## API
| Method | Route | Access |
|---|---|---|
| POST | /api/auth/register, /api/auth/login | Public |
| GET | /api/products?q=&category= | Public |
| POST / PUT / DELETE | /api/products, /api/products/:id | Admin |
| POST | /api/orders | Logged in |
| GET | /api/orders | User: own · Admin: all |
| PATCH | /api/orders/:id/status | Admin |

## Structure
`server.js` (API) · `schema.sql` (tables) · `sample_products.sql` (39 demo products) · `seed.js` (setup) · `public/index.html` (frontend)

## Sample products
`npm run seed` loads 39 demo products (Home, Kitchen, Travel, Tech, Stationery, Apparel, Accessories, Fitness). Already seeded? Run `npm run seed` again to add the new ones (existing products are not duplicated), or run `psql shopsmith -f sample_products.sql`.
