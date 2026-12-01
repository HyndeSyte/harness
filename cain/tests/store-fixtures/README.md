Recorded fixtures for cain/tests/store-price.test.ts: a made-up store (shop.alderline.example), its
product JSON in the three shapes the reader takes (product.js, product.json, products.json), a variant id
that differs while its title claims it matches, planted instructions and shell punctuation in titles,
descriptions and tags, a malformed answer and a challenge page. No real store's data.

Added in Cain 0.20.3 (cain/tests/store-price-fixes.test.ts): a pair of trousers that lists Waist and Inseam as two
options, in product.js (names as strings) and product.json (names as objects, the inseam first). In its review's
round 1: product pages that state the currency in og:price:currency (page-og.html, with planted text naming
another currency), in JSON-LD offers (page-ld.html), in neither (page-none.html, which says USD only in body text
and a script) and in both, disagreeing (page-mixed.html); a robots.txt modelled on Shopify's default, with an
added group for the reader's own user agent (robots-shopify.txt); a product.js priced in subunits
(subunits.js.json, 100000 and 2500); and trousers whose options give no waist x inseam token (eu-size, size-long,
unrelated-numeric, cm, decimal) or give one in another order or among three options (reversed, three-options, with
a planted colour value).

In its review's round 2: page-og.html states 128.00 (the sweater's product.js price), page-ld.html names each
offer's variant in its url (two at 128.00, as a string and a number, one at 1.00 that must not confirm),
page-jeans.html states the trousers' 138.00, and size-length.js.json lists Size 48 + Length 32 (no waist named,
so no waist x inseam token).
