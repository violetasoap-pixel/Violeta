// Cart sidebar. In server.js, add this line right after the app.use(session(...)) line:
// app.use(require('./sidebar')(db));
const h = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const money = c => '$' + (c / 100).toFixed(2);

const assets = `<style>
#cart-side{margin:0 0 0 auto;width:min(22rem,90vw);height:100%;max-height:100%;box-sizing:border-box;padding:1.5rem;border:0;border-left:3px solid #c9b6e4;background:#fffaf3;color:#2f3550;overflow:auto}
#cart-side[open]{display:flex;flex-direction:column}
#cart-side .items{flex:1}
#cart-side button{font:inherit;cursor:pointer;background:#fff;color:#2f3550;border:2px solid #c9b6e4;border-radius:999px;padding:.3rem 1rem}
#cart-side nav{display:flex;flex-wrap:wrap;gap:1rem;border-top:2px solid #c9b6e4;padding-top:1rem}
#cart-side nav a{flex:1;text-align:center;padding:.6rem 1rem;border-radius:999px;background:#7b3fc4;color:#fff;text-decoration:none}
#cart-side::backdrop{background:rgb(0 0 0 / .4)}
</style>
<script>
document.querySelector('header a[href="/cart"]')?.addEventListener('click', e => {
  e.preventDefault(); document.getElementById('cart-side').showModal();
});
</script>`;

function sidebar(items) {
  const rows = items.map(p => `<form method="post" action="/cart/remove/${p.id}"><p>${h(p.name)} × ${p.qty}: ${money(p.cents * p.qty)} <button>Remove</button></p></form>`).join('');
  const total = items.reduce((t, p) => t + p.cents * p.qty, 0);
  return `<dialog id="cart-side" aria-label="Your cart">
<form method="dialog"><button>Close</button></form><h2>Your cart</h2>
<div class="items">${items.length ? `${rows}<h3>Total: ${money(total)}</h3><p>Ontario only.${+process.env.SHIPPING_CENTS > 0 ? (total >= (+process.env.FREE_SHIPPING_CENTS || 5000) ? ' Free shipping!' : ' Plus ' + money(+process.env.SHIPPING_CENTS) + ' shipping, free over ' + money(+process.env.FREE_SHIPPING_CENTS || 5000) + '.') : ''}</p><form method="post" action="/checkout"><p><label><input type="checkbox" name="gift" value="yes"> This is a gift</label><br><textarea name="note" maxlength="300" placeholder="Gift message (optional)"></textarea></p><button>Pay with PayPal or card</button></form>` : '<p>Your cart is empty.</p>'}</div>
<nav><a href="/starter-pages.html">Help &amp; policies</a></nav>
</dialog>${assets}`;
}

module.exports = db => async (req, res, next) => {
  if (req.method !== 'GET') return next();
  try {
    const ids = Object.keys(req.session.cart || {}).map(Number);
    const rows = ids.length ? (await db.query('SELECT * FROM products WHERE active AND id = ANY($1::int[])', [ids])).rows : [];
    const send = res.send.bind(res);
    res.send = body => {
      if (typeof body === 'string' && body.startsWith('<!doctype')) {
        const cart = req.session?.cart || {};
        body += sidebar(rows.filter(p => cart[p.id]).map(p => ({ ...p, qty: cart[p.id] })));
      }
      return send(body);
    };
    next();
  } catch (e) { next(e); }
};
