// =====================================================================
// 01_load_and_check.js  -  075094 Nirvan Sehgal, Assignment 2 (DBMS)
// Loads the CLEANED Olist data into the database `olist_a2`, creates indexes,
// and re-checks counts, totals, references and types inside MongoDB.
// Run:  mongosh --quiet --file mongo/01_load_and_check.js
//   or paste the whole file into the mongosh shell of MongoDB Compass.
// Output is also saved to outputs/01_load_output.txt
// =====================================================================
var BASE = (typeof __dirname !== 'undefined') ? __dirname + '/..'
  : 'C:/Users/nirva/Documents/075094_Nirvan Sehgal_Assignment 2';
var OUT_LINES = [];
var fmt = (x) => { try { return require('util').inspect(x, { depth: 8, colors: false, breakLength: 110 }); }
                   catch (e) { return EJSON.stringify(x, null, 2, { relaxed: true }); } };
var log = (...a) => { OUT_LINES.push(a.join(' ')); print(...a); };
var logjson = (x) => { OUT_LINES.push(fmt(x)); printjson(x); };
var saveOutput = (name) => require('fs').writeFileSync(`${BASE}/outputs/${name}`, OUT_LINES.join('\n') + '\n');
var readJson = (path) => EJSON.parse(require('fs').readFileSync(path, 'utf8'));   // {"$date":..} -> Date

db = db.getSiblingDB('olist_a2');
db.dropDatabase();
log('MongoDB server version:', db.version());

// ---- 1. insert (orders embed customer, items, payments, reviews; items reference products and sellers)
for (var i = 1; i <= 5; i++) {
  var docs = readJson(`${BASE}/data/clean/orders_${i}.json`);
  db.orders.insertMany(docs, { ordered: false });
  log(`  loaded orders_${i}.json: ${docs.length} orders`);
}
db.products.insertMany(readJson(`${BASE}/data/clean/products.json`), { ordered: false });
db.sellers.insertMany(readJson(`${BASE}/data/clean/sellers.json`), { ordered: false });

// ---- 2. indexes used by the analysis
db.orders.createIndex({ status: 1, purchasedAt: 1 });
db.orders.createIndex({ 'customer.state': 1 });
db.orders.createIndex({ 'items.sellerId': 1 });
db.orders.createIndex({ 'items.productId': 1 });

// ---- 3. counts and totals (must equal outputs/reconciliation.txt from the cleaning step)
log('\nA. Document and embedded-record counts');
logjson(db.orders.aggregate([{ $group: { _id: null,
  orders: { $sum: 1 }, items: { $sum: { $size: '$items' } },
  payments: { $sum: { $size: '$payments' } }, reviews: { $sum: { $size: '$reviews' } } } },
  { $project: { _id: 0, orders: 1, items: 1, payments: 1, reviews: 1 } }]).toArray()[0]);
log('products:', db.products.countDocuments(), ' sellers:', db.sellers.countDocuments());

log('\nB. Money totals in BRL (item price, freight, payments)');
logjson(db.orders.aggregate([
  { $project: { p: { $sum: '$items.price' }, f: { $sum: '$items.freight' }, v: { $sum: '$payments.value' } } },
  { $group: { _id: null, itemPrice: { $sum: '$p' }, freight: { $sum: '$f' }, payments: { $sum: '$v' } } },
  { $project: { _id: 0, itemPrice: { $round: ['$itemPrice', 2] }, freight: { $round: ['$freight', 2] },
                payments: { $round: ['$payments', 2] } } }]).toArray()[0]);

// ---- 4. checks inside MongoDB (all should be 0)
var cnt = (coll, pipeline) => { var r = db.getCollection(coll).aggregate([...pipeline, { $count: 'n' }]).toArray(); return r.length ? r[0].n : 0; };
log('\nC. Integrity checks after loading (expected 0)');
logjson({
  itemSellerWithoutSeller: cnt('orders', [{ $unwind: '$items' },
    { $lookup: { from: 'sellers', localField: 'items.sellerId', foreignField: '_id', as: 's' } }, { $match: { s: { $size: 0 } } }]),
  itemProductWithoutProduct: cnt('orders', [{ $unwind: '$items' },
    { $lookup: { from: 'products', localField: 'items.productId', foreignField: '_id', as: 'p' } }, { $match: { p: { $size: 0 } } }]),
  purchasedAtNotDate: db.orders.countDocuments({ purchasedAt: { $not: { $type: 'date' } } }),
  reviewScoreOutside1to5: db.orders.countDocuments({ reviews: { $elemMatch: { $or: [{ score: { $lt: 1 } }, { score: { $gt: 5 } }] } } }),
  negativePriceOrFreight: db.orders.countDocuments({ $or: [{ 'items.price': { $lte: 0 } }, { 'items.freight': { $lt: 0 } }] }),
  deliveredBeforePurchase: db.orders.countDocuments({ $expr: { $lt: ['$deliveredAt', '$purchasedAt'] }, deliveredAt: { $ne: null } }),
  stateNotBrazilianUF: db.orders.countDocuments({ 'customer.state': { $nin: ['AC','AL','AM','AP','BA','CE','DF','ES','GO','MA','MG','MS',
    'MT','PA','PB','PE','PI','PR','RJ','RN','RO','RR','RS','SC','SE','SP','TO'] } })
});

log('\nD. Records kept with a quality flag (excluded where the analysis says so)');
logjson(db.orders.aggregate([{ $unwind: '$qualityFlags' }, { $group: { _id: '$qualityFlags', orders: { $sum: 1 } } },
  { $sort: { orders: -1 } }]).toArray());
logjson({ reviewsFlaggedCreatedBeforePurchase: cnt('orders', [{ $unwind: '$reviews' },
  { $match: { 'reviews.qualityFlags': 'created_before_purchase' } }]) });

log('\nE. Orders by status');
logjson(db.orders.aggregate([{ $group: { _id: '$status', orders: { $sum: 1 } } }, { $sort: { orders: -1 } }]).toArray());
saveOutput('01_load_output.txt');
