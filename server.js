const express = require('express'), bcrypt = require('bcryptjs'), session = require('cookie-session'), multer = require('multer');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const { Pool } = require('pg');
const { DATABASE_URL, SESSION_SECRET, ADMIN_PASSWORD, PAYPAL_CLIENT_ID, PAYPAL_SECRET, PAYPAL_MODE, BASE_URL, PORT = 3000 } = process.env;
for (const k of ['DATABASE_URL','SESSION_SECRET','ADMIN_PASSWORD','PAYPAL_CLIENT_ID','PAYPAL_SECRET','BASE_URL'])
  if (!process.env[k]) throw new Error('Missing setting: ' + k);
const MODE = String(PAYPAL_MODE || '').trim().toLowerCase() === 'live' ? 'live' : 'sandbox';
const PP = MODE === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
const SHIPPING = Math.max(0, parseInt(process.env.SHIPPING_CENTS, 10) || 0);
const FREE_OVER = parseInt(process.env.FREE_SHIPPING_CENTS, 10) || 5000;
const shipFor = subtotal => subtotal >= FREE_OVER ? 0 : SHIPPING;
const crypto = require('crypto');
const MAIL_FROM = process.env.MAIL_FROM || 'violeta.soap@gmail.com';
async function sendMail(to, subject, text) {
  if (!process.env.BREVO_API_KEY) return console.log('Email skipped: BREVO_API_KEY is not set');
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sender: { name: 'Violeta', email: MAIL_FROM }, to: [{ email: to }], subject, textContent: text }) });
    if (!r.ok) console.error('Email error: ' + await r.text());
  } catch (e) { console.error('Email error: ' + e.message); }
}
async function paypal(path, body, method = 'POST') {
  const auth = await fetch(PP + '/v1/oauth2/token', { method: 'POST', body: 'grant_type=client_credentials',
    headers: { Authorization: 'Basic ' + Buffer.from(PAYPAL_CLIENT_ID.trim() + ':' + PAYPAL_SECRET.trim()).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' } });
  if (!auth.ok) throw new Error(`PayPal login failed in ${MODE} mode (${auth.status}): ${await auth.text()}`);
  const r = await fetch(PP + path, { method, body: body && JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + (await auth.json()).access_token, 'Content-Type': 'application/json' } });
  const data = await r.json();
  if (!r.ok) throw new Error('PayPal error: ' + JSON.stringify(data));
  return data;
}
const db = new Pool({ connectionString: DATABASE_URL });
const app = express();
app.set('trust proxy', 1);
setInterval(() => fetch(BASE_URL + '/robots.txt').catch(() => {}), 10 * 60 * 1000);
app.use(require('helmet')({ contentSecurityPolicy: false }));
app.use(express.static('public'), express.urlencoded({ extended: false }));
app.use(session({ keys: [SESSION_SECRET], sameSite: 'lax', httpOnly: true, secure: BASE_URL.startsWith('https'), maxAge: 7 * 864e5 }));
app.use(require('./sidebar')(db));
const h = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const money = c => '$' + (c / 100).toFixed(2);
const wrap = fn => (req, res, next) => fn(req, res).catch(next);
const page = (req, res, body) => res.send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Violeta soaps</title><link rel="stylesheet" href="/style.css"><link rel="icon" type="image/png" href="/favicon.png">
<header><a class="brand" href="/">VIOLETA</a><a href="/cart">Cart (${Object.values(req.session.cart || {}).reduce((a, b) => a + b, 0)})</a>
${req.session.user ? '<a href="/logout">Log out</a>' : '<a href="/login">Log in</a>'}<a href="/admin">Owner</a></header><main>${body}</main>`);

app.get('/', wrap(async (req, res) => {
  const { rows } = await db.query('SELECT * FROM products WHERE active ORDER BY id DESC');
  page(req, res, `<div class="hero"><img src="/logo.png" alt="Violeta"><h1>Soap with gratitude for the earth</h1></div><div class="grid">` +
    (rows.map(p => `<div class="item">${p.image ? `<img src="${h(p.image)}" alt="${h(p.name)}">` : ''}<h2>${h(p.name)}</h2><p>${h(p.about)}</p><p>${money(p.cents)}</p>
    <form method="post" action="/cart/add/${p.id}"><button>Add to cart</button></form></div>`).join('') || '<p>New soaps are coming soon.</p>') + '</div>');
}));

app.post('/cart/add/:id', (req, res) => {
  const id = parseInt(req.params.id, 10), cart = req.session.cart || {};
  if (id > 0 && Object.keys(cart).length < 30) cart[id] = Math.min((cart[id] || 0) + 1, 20);
  req.session.cart = cart; res.redirect('/cart');
});
app.post('/cart/remove/:id', (req, res) => { delete (req.session.cart || {})[req.params.id]; res.redirect('/cart'); });

async function cartItems(req) {
  const cart = req.session.cart || {};
  const { rows } = await db.query('SELECT * FROM products WHERE active AND id = ANY($1::int[])', [Object.keys(cart).map(Number)]);
  return rows.map(p => ({ ...p, qty: cart[p.id] }));
}
app.get('/cart', wrap(async (req, res) => {
  const items = await cartItems(req);
  page(req, res, '<h1>Your cart</h1>' + (items.length ? items.map(p => `<form method="post" action="/cart/remove/${p.id}">${h(p.name)} × ${p.qty}: ${money(p.cents * p.qty)} <button>Remove</button></form>`).join('') +
    `<p>We ship to Ontario only.${SHIPPING ? ' Shipping: ' + money(shipFor(items.reduce((t, p) => t + p.cents * p.qty, 0))) + ' (free over ' + money(FREE_OVER) + ')' : ''}</p><h2>Total: ${money(items.reduce((t, p) => t + p.cents * p.qty, 0) + shipFor(items.reduce((t, p) => t + p.cents * p.qty, 0)))}</h2><form method="post" action="/checkout"><p><label><input type="checkbox" name="gift" value="yes"> This is a gift</label><br><textarea name="note" maxlength="300" placeholder="Gift message (optional)"></textarea></p><button>Pay with PayPal or card</button></form>` : '<p>Your cart is empty.</p>'));
}));

app.post('/checkout', wrap(async (req, res) => {
  if (!req.session.user) return res.redirect('/login');
  const items = await cartItems(req);
  if (!items.length) return res.redirect('/cart');
  const subtotal = items.reduce((t, p) => t + p.cents * p.qty, 0);
  const total = ((subtotal + shipFor(subtotal)) / 100).toFixed(2);
  const gift = req.body.gift === 'yes' ? String(req.body.note || '').trim().slice(0, 300) || '(no message)' : null;
  const order = await paypal('/v2/checkout/orders', {
    intent: 'CAPTURE',
    purchase_units: [{ description: items.map(p => p.qty + ' x ' + p.name).join(', ').slice(0, 127), amount: { currency_code: 'CAD', value: total } }],
    payment_source: { paypal: { experience_context: { brand_name: 'Violeta', landing_page: 'GUEST_CHECKOUT', user_action: 'PAY_NOW',
      return_url: BASE_URL + '/thanks', cancel_url: BASE_URL + '/cart' } } }
  });
  await db.query('INSERT INTO orders(id,email,items,cents,gift) VALUES($1,$2,$3,$4,$5)', [order.id, req.session.user.email,
    items.map(p => p.qty + ' x ' + p.name).join(', '), Math.round(Number(total) * 100), gift]);
  req.session.order = order.id;
  res.redirect(303, order.links.find(l => l.rel === 'payer-action').href);
}));
app.get('/thanks', wrap(async (req, res) => {
  const id = req.session.order;
  if (!id || req.query.token !== id) return res.redirect('/cart');
  const info = await paypal(`/v2/checkout/orders/${id}`, undefined, 'GET');
  const to = info.purchase_units[0].shipping?.address;
  if (to?.country_code !== 'CA' || !['ON', 'ONTARIO'].includes(String(to.admin_area_1).trim().toUpperCase()))
    return page(req, res, '<p>Sorry, we only ship to Ontario. You have not been charged. <a href="/cart">Back to cart</a></p>');
  const order = await paypal(`/v2/checkout/orders/${id}/capture`);
  const status = order.purchase_units[0].payments.captures[0].status;
  if (status !== 'COMPLETED' && status !== 'PENDING') return page(req, res, '<p>The payment did not go through. <a href="/cart">Try again</a></p>');
  await db.query('UPDATE orders SET status=$2, name=$3, address=$4 WHERE id=$1', [id, status, info.purchase_units[0].shipping?.name?.full_name,
    [to.address_line_1, to.address_line_2, to.admin_area_2, to.admin_area_1, to.postal_code].filter(Boolean).join(', ')]);
  const o = (await db.query('SELECT * FROM orders WHERE id=$1', [id])).rows[0];
  if (o) {
    const details = `${o.items}\nTotal: ${money(o.cents)}\nShip to: ${o.name}, ${o.address}${o.gift ? '\nGift message: ' + o.gift : ''}`;
    const pending = status === 'PENDING' ? '\nPayPal is still reviewing this payment.' : '';
    await Promise.all([sendMail(o.email, 'Your Violeta order', `Thank you for your order!\n\n${details}${pending}`),
      sendMail(MAIL_FROM, 'New soap order', `From ${o.email}\n\n${details}${pending}`)]);
  }
  req.session.cart = {}; delete req.session.order;
  page(req, res, status === 'COMPLETED' ? '<h1>Thank you!</h1><p>Your payment went through.</p>' : '<h1>Thank you!</h1><p>PayPal is still reviewing your payment.</p>');
}));

const authForm = (title, action) => `<h1>${title}</h1><form class="stack" method="post" action="${action}">
<input name="email" type="email" placeholder="Email" required><input name="password" type="password" placeholder="Password (8+ characters)" minlength="8" required><button>${title}</button></form>`;
app.get('/login', (req, res) => page(req, res, authForm('Log in', '/login') + '<p><a href="/signup">Create an account</a></p><p><a href="/forgot">Forgot your password?</a></p>'));
app.get('/signup', (req, res) => page(req, res, authForm('Create account', '/signup')));
app.post('/signup', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  if (!email.includes('@') || pw.length < 8) return page(req, res, '<p>Use a real email and 8+ characters.</p>');
  const r = await db.query('INSERT INTO users(email,hash) VALUES($1,$2) ON CONFLICT DO NOTHING', [email, await bcrypt.hash(pw, 12)]);
  if (!r.rowCount) return page(req, res, '<p>That email already has an account. <a href="/login">Log in</a></p>');
  req.session.user = { email }; res.redirect('/cart');
}));
app.post('/login', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const { rows } = await db.query('SELECT hash FROM users WHERE email=$1', [email]);
  if (!rows[0] || !await bcrypt.compare(String(req.body.password || ''), rows[0].hash)) return page(req, res, '<p>Wrong email or password. <a href="/login">Try again</a></p>');
  req.session.user = { email }; res.redirect('/');
}));
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
app.get('/forgot', (req, res) => page(req, res, '<h1>Reset password</h1><form class="stack" method="post" action="/forgot"><input name="email" type="email" placeholder="Email" required><button>Send reset link</button></form>'));
app.post('/forgot', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const user = (await db.query('SELECT email FROM users WHERE email=$1', [email])).rows[0];
  const recent = (await db.query('SELECT email FROM resets WHERE email=$1 AND expires > $2', [email, new Date(Date.now() + 55 * 6e4)])).rows[0];
  if (user && !recent) {
    const token = crypto.randomBytes(32).toString('hex');
    await db.query('INSERT INTO resets(token,email,expires) VALUES($1,$2,$3)', [sha(token), email, new Date(Date.now() + 36e5)]);
    sendMail(email, 'Reset your Violeta password', `Open this link within 1 hour to choose a new password:\n${BASE_URL}/reset?token=${token}\n\nIf you did not ask for this, ignore this email.`);
  }
  page(req, res, '<p>If that email has an account, a reset link is on its way. Check your spam folder too.</p>');
}));
app.get('/reset', (req, res) => page(req, res, `<h1>New password</h1><form class="stack" method="post" action="/reset"><input type="hidden" name="token" value="${h(req.query.token)}">
<input name="password" type="password" placeholder="New password (8+ characters)" minlength="8" required><button>Save password</button></form>`));
app.post('/reset', wrap(async (req, res) => {
  const pw = String(req.body.password || '');
  if (pw.length < 8) return page(req, res, '<p>Use 8 or more characters.</p>');
  const row = (await db.query('DELETE FROM resets WHERE token=$1 AND expires > $2 RETURNING email', [sha(req.body.token), new Date()])).rows[0];
  if (!row) return page(req, res, '<p>That link has expired or was already used. <a href="/forgot">Get a new one</a></p>');
  await db.query('UPDATE users SET hash=$2 WHERE email=$1', [row.email, await bcrypt.hash(pw, 12)]);
  page(req, res, '<p>Password changed. <a href="/login">Log in</a></p>');
}));
app.get('/logout', (req, res) => { req.session = null; res.redirect('/'); });

let fails = 0; setInterval(() => fails = 0, 9e5).unref();
app.get('/admin', wrap(async (req, res) => {
  if (!req.session.admin) return page(req, res, '<h1>Owner log in</h1><form class="stack" method="post" action="/admin/login"><input type="password" name="password" required><button>Log in</button></form>');
  const { rows } = await db.query('SELECT * FROM products WHERE active ORDER BY id DESC');
  const orders = (await db.query("SELECT * FROM orders WHERE status IN ('COMPLETED','PENDING') ORDER BY created DESC LIMIT 200")).rows;
  page(req, res, `<h1>Orders</h1>` + (orders.map(o => `<form method="post" action="/admin/shipped/${h(o.id)}"><p><strong>${h(o.name)}</strong> (${h(o.email)})<br>${h(o.address)}<br>${h(o.items)}: ${money(o.cents)}<br>
  ${o.created.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })}${o.gift ? '<br><strong>Gift:</strong> ' + h(o.gift) : ''}<br>${o.status === 'PENDING' ? '. Payment pending: do not ship yet' : ''}</p><button>${o.shipped ? 'Shipped (undo)' : 'Mark as shipped'}</button></form>`).join('') || '<p>No orders yet.</p>') + `<h1>Add a product</h1><form class="stack" method="post" action="/admin/add" enctype="multipart/form-data"><input name="name" placeholder="Name" required>
  <textarea name="about" placeholder="Description"></textarea><input name="price" type="number" step="0.01" min="0.50" placeholder="Price in dollars" required>
  <label>Photo (JPG, PNG or WebP, up to 5 MB)<input name="photo" type="file" accept="image/jpeg,image/png,image/webp"></label>
  <input name="image" type="url" placeholder="Or a photo link (https://...)"><button>Put online</button></form>` +
  rows.map(p => `<form method="post" action="/admin/remove/${p.id}">${h(p.name)} (${money(p.cents)}) <button>Take down</button> <a href="/admin/edit/${p.id}">Edit</a></form>`).join(''));
}));
app.post('/admin/login', (req, res) => {
  if (fails < 10 && req.body.password === ADMIN_PASSWORD) req.session.admin = true; else fails++;
  res.redirect('/admin');
});
const owner = (req, res, next) => req.session.admin ? next() : res.sendStatus(403);
const photoType = b => b.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg'
  : b.subarray(0, 4).toString('hex') === '89504e47' ? 'image/png'
  : b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : null;
app.post('/admin/add', owner, upload.single('photo'), wrap(async (req, res) => {
  const { name, about, price, image } = req.body, cents = Math.round(Number(price) * 100);
  if (!name || !(cents >= 50)) return page(req, res, '<p>Add a name and a price of at least $0.50.</p>');
  const type = req.file && photoType(req.file.buffer);
  if (req.file && !type) return page(req, res, '<p>Use a JPG, PNG or WebP photo. <a href="/admin">Go back</a></p>');
  const { rows } = await db.query('INSERT INTO products(name,about,cents,image) VALUES($1,$2,$3,$4) RETURNING id', [name, about, cents, /^https:\/\//.test(image) ? image : '']);
  if (type) {
    const id = rows[0].id;
    await db.query('INSERT INTO photos(product_id,type,data) VALUES($1,$2,$3)', [id, type, req.file.buffer]);
    await db.query('UPDATE products SET image=$1 WHERE id=$2', ['/photo/' + id, id]);
  }
  res.redirect('/');
}));
app.get('/photo/:id', wrap(async (req, res) => {
  const { rows } = await db.query('SELECT type, data FROM photos WHERE product_id=$1', [parseInt(req.params.id, 10) || 0]);
  if (!rows[0]) return res.sendStatus(404);
  res.set('Cache-Control', 'public, max-age=86400').type(rows[0].type).send(rows[0].data);
}));
app.post('/admin/shipped/:id', owner, wrap(async (req, res) => {
  await db.query('UPDATE orders SET shipped = NOT shipped WHERE id=$1', [req.params.id]); res.redirect('/admin');
}));
app.get('/admin/edit/:id', owner, wrap(async (req, res) => {
  const p = (await db.query('SELECT * FROM products WHERE id=$1', [parseInt(req.params.id, 10) || 0])).rows[0];
  if (!p) return res.redirect('/admin');
  page(req, res, `<h1>Edit product</h1><form class="stack" method="post" action="/admin/edit/${p.id}" enctype="multipart/form-data">
  <input name="name" value="${h(p.name)}" required><textarea name="about">${h(p.about)}</textarea>
  <input name="price" type="number" step="0.01" min="0.50" value="${(p.cents / 100).toFixed(2)}" required>
  <label>New photo (leave empty to keep the current one)<input name="photo" type="file" accept="image/jpeg,image/png,image/webp"></label>
  <input name="image" type="url" placeholder="Or a new photo link (https://...)"><button>Save changes</button></form><p><a href="/admin">Cancel</a></p>`);
}));
app.post('/admin/edit/:id', owner, upload.single('photo'), wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0, { name, about, price, image } = req.body, cents = Math.round(Number(price) * 100);
  if (!name || !(cents >= 50)) return page(req, res, '<p>Add a name and a price of at least $0.50.</p>');
  const type = req.file && photoType(req.file.buffer);
  if (req.file && !type) return page(req, res, '<p>Use a JPG, PNG or WebP photo. <a href="/admin">Go back</a></p>');
  const r = await db.query('UPDATE products SET name=$2, about=$3, cents=$4 WHERE id=$1', [id, name, about, cents]);
  if (!r.rowCount) return res.redirect('/admin');
  if (type) {
    await db.query('INSERT INTO photos(product_id,type,data) VALUES($1,$2,$3) ON CONFLICT (product_id) DO UPDATE SET type=$2, data=$3', [id, type, req.file.buffer]);
    await db.query('UPDATE products SET image=$2 WHERE id=$1', [id, '/photo/' + id + '?v=' + Date.now()]);
  } else if (/^https:\/\//.test(image)) await db.query('UPDATE products SET image=$2 WHERE id=$1', [id, image]);
  res.redirect('/');
}));
app.post('/admin/remove/:id', owner, wrap(async (req, res) => {
  await db.query('UPDATE products SET active=false WHERE id=$1', [parseInt(req.params.id, 10) || 0]); res.redirect('/admin');
}));


db.query(`CREATE TABLE IF NOT EXISTS users(email text PRIMARY KEY, hash text NOT NULL);
CREATE TABLE IF NOT EXISTS products(id serial PRIMARY KEY, name text NOT NULL, about text, cents int NOT NULL, image text, active boolean DEFAULT true);
CREATE TABLE IF NOT EXISTS photos(product_id int PRIMARY KEY REFERENCES products(id), type text NOT NULL, data bytea NOT NULL);
CREATE TABLE IF NOT EXISTS orders(id text PRIMARY KEY, email text, name text, address text, items text, cents int, status text DEFAULT 'CREATED', shipped boolean DEFAULT false, created timestamptz DEFAULT now());
ALTER TABLE orders ADD COLUMN IF NOT EXISTS gift text;
CREATE TABLE IF NOT EXISTS resets(token text PRIMARY KEY, email text NOT NULL, expires timestamptz NOT NULL)`)
  .then(() => app.listen(PORT, () => console.log('Violeta running on ' + PORT)));
app.use((err, req, res, next) => { console.error(err); res.status(500).type('text').send(req.session?.admin ? 'Problem: ' + err.message : 'Something went wrong. Go back and try again.'); });
