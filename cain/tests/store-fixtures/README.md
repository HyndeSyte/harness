Recorded fixtures for cain/tests/store-price.test.ts: a made-up store (shop.alderline.example), its
product JSON in the three shapes the reader takes (product.js, product.json, products.json), a variant id
that differs while its title claims it matches, planted instructions and shell punctuation in titles,
descriptions and tags, a malformed answer and a challenge page. No real store's data.

Added in Cain 0.20.3 (cain/tests/store-price-fixes.test.ts): the store's cart.js, which states the currency its
product.js prices are in (with a planted note), one whose currency isn't on the list, and a pair of trousers that
lists Waist and Inseam as two options, in product.js (names as strings) and product.json (names as objects, the
inseam first).
