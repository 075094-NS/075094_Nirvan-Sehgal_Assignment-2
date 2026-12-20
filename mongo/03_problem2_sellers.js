// =====================================================================
// 03_problem2_sellers.js  -  075094 Nirvan Sehgal, Assignment 2 (DBMS)
// PROBLEM 2: Which established sellers generate unusually many unhappy customers?
//   Stakeholder : Seller Relations (marketplace) manager
//   Decision    : which sellers to put into a quality-improvement programme before
//                 extending benefits to all sellers
//   Population  : delivered orders (Jan 2017 - Aug 2018) that come from ONE seller
//                 and have a usable review (so the review can be attributed)
//   Metric      : low-review rate = orders whose latest review is 1-2 stars / reviewed orders
//                 (per seller, per cent); sellers ranked only with >= 50 reviewed orders;
//                 flagged when the rate is at least twice the platform rate
// Run:  mongosh --quiet --file mongo/03_problem2_sellers.js   (or paste into Compass)
// =====================================================================
var BASE = (typeof __dirname !== 'undefined') ? __dirname + '/..'
  : 'C:/Users/nirva/Documents/075094_Nirvan Sehgal_Assignment 2';
var OUT_LINES = [];
var fmt = (x) => { try { return require('util').inspect(x, { depth: 8, colors: false, breakLength: 110 }); }
                   catch (e) { return EJSON.stringify(x, null, 2, { relaxed: true }); } };
var log = (...a) => { OUT_LINES.push(a.join(' ')); print(...a); };
var logjson = (x) => { OUT_LINES.push(fmt(x)); printjson(x); };
var show = (t, x) => { log('\n' + '='.repeat(72) + '\n' + t + '\n' + '='.repeat(72)); if (Array.isArray(x)) x.forEach(logjson); else logjson(x); };
var saveOutput = (name) => require('fs').writeFileSync(`${BASE}/outputs/${name}`, OUT_LINES.join('\n') + '\n');
db = db.getSiblingDB('olist_a2');

var START = new Date('2017-01-01T00:00:00Z'), END = new Date('2018-09-01T00:00:00Z');
var MIN_ORDERS = 50;      // a seller is ranked only with >= 50 reviewed orders

// Stages shared by every query, in this order:
//  1 $match      population filter first (uses the {status, purchasedAt} index, shrinks the data early)
//  2 $addFields  sellerIds (distinct sellers in the order), latest usable review, lateness, order GMV
//  3 $match      keep single-seller orders that have a usable review
//  4 $addFields  seller id, low-review flag, late flag
var base = [
  { $match: { status: 'delivered', deliveredAt: { $ne: null }, purchasedAt: { $gte: START, $lt: END } } },
  { $addFields: {
      sellerIds: { $setUnion: ['$items.sellerId', []] },
      latest: { $arrayElemAt: [{ $filter: { input: '$reviews', as: 'r',
        cond: { $not: { $in: ['created_before_purchase', { $ifNull: ['$$r.qualityFlags', []] }] } } } }, -1] },
      daysLate: { $dateDiff: { startDate: '$estimatedAt', endDate: '$deliveredAt', unit: 'day' } },
      gmv: { $sum: '$items.price' } } },
  { $match: { sellerIds: { $size: 1 }, latest: { $exists: true } } },
  { $addFields: { sellerId: { $first: '$sellerIds' },
                  low: { $lte: ['$latest.score', 2] }, late: { $gt: ['$daysLate', 0] } } }
];

// ---- 2.1 platform baseline
var plat = db.orders.aggregate([...base,
  { $group: { _id: null, orders: { $sum: 1 }, low: { $sum: { $cond: ['$low', 1, 0] } }, gmv: { $sum: '$gmv' },
              sellers: { $addToSet: '$sellerId' } } },
  { $project: { _id: 0, reviewedOrders: '$orders', lowReviews: '$low', sellers: { $size: '$sellers' },
                platformLowRatePct: { $round: [{ $multiply: [100, { $divide: ['$low', '$orders'] }] }, 2] },
                gmvBRL: { $round: ['$gmv', 2] } } }]).toArray()[0];
show('2.1  Population and platform low-review rate', plat);
var FLAG_PCT = Math.round(2 * 100 * plat.lowReviews / plat.reviewedOrders * 100) / 100;   // 2 x platform rate

// ---- 2.2 per-seller metrics (one $group), then eligibility, rates and ranking
var perSeller = [...base,
  { $group: { _id: '$sellerId', orders: { $sum: 1 }, low: { $sum: { $cond: ['$low', 1, 0] } },
              late: { $sum: { $cond: ['$late', 1, 0] } },
              lowOnTime: { $sum: { $cond: [{ $and: ['$low', { $not: ['$late'] }] }, 1, 0] } },
              gmv: { $sum: '$gmv' } } },
  { $addFields: { lowRatePct: { $round: [{ $multiply: [100, { $divide: ['$low', '$orders'] }] }, 2] },
                  lateRatePct: { $round: [{ $multiply: [100, { $divide: ['$late', '$orders'] }] }, 2] },
                  lowRateOnTimePct: { $cond: [{ $eq: ['$orders', '$late'] }, null,
                    { $round: [{ $multiply: [100, { $divide: ['$lowOnTime', { $subtract: ['$orders', '$late'] }] }] }, 2] }] },
                  gmv: { $round: ['$gmv', 2] } } }];

var elig = db.orders.aggregate([...perSeller, { $match: { orders: { $gte: MIN_ORDERS } } },
  { $group: { _id: null, sellers: { $sum: 1 }, orders: { $sum: '$orders' }, gmv: { $sum: '$gmv' } } },
  { $project: { _id: 0, eligibleSellers: '$sellers', ordersCovered: '$orders',
                ordersCoveredPct: { $round: [{ $multiply: [100, { $divide: ['$orders', plat.reviewedOrders] }] }, 2] },
                gmvCoveredPct: { $round: [{ $multiply: [100, { $divide: ['$gmv', plat.gmvBRL] }] }, 2] } } }]).toArray()[0];
show(`2.2  Sellers eligible for ranking (>= ${MIN_ORDERS} reviewed orders)`, elig);

show(`2.3  Top 15 eligible sellers by low-review rate (flag line: ${FLAG_PCT}% = 2 x platform)`, db.orders.aggregate([
  ...perSeller, { $match: { orders: { $gte: MIN_ORDERS } } },
  { $sort: { lowRatePct: -1, orders: -1 } }, { $limit: 15 },
  { $lookup: { from: 'sellers', localField: '_id', foreignField: '_id', as: 's' } },          // reference -> seller
  { $project: { sellerId: '$_id', _id: 0, state: { $first: '$s.state' }, city: { $first: '$s.city' },
                orders: 1, low: 1, lowRatePct: 1, lateRatePct: 1, lowRateOnTimePct: 1, gmv: 1,
                flagged: { $gte: ['$lowRatePct', FLAG_PCT] } } }]).toArray());

// ---- 2.4 summary of flagged sellers and how much of the problem they hold
var flaggedIds = db.orders.aggregate([...perSeller,
  { $match: { orders: { $gte: MIN_ORDERS }, lowRatePct: { $gte: FLAG_PCT } } }, { $project: { _id: 1 } }]).toArray().map(d => d._id);
show('2.4  Flagged sellers: size of the problem', db.orders.aggregate([...perSeller,
  { $match: { _id: { $in: flaggedIds } } },
  { $group: { _id: null, flaggedSellers: { $sum: 1 }, orders: { $sum: '$orders' }, lowReviews: { $sum: '$low' },
              gmv: { $sum: '$gmv' },
              stillHighWhenOnTime: { $sum: { $cond: [{ $gte: ['$lowRateOnTimePct', FLAG_PCT] }, 1, 0] } } } },
  { $project: { _id: 0, flaggedSellers: 1, orders: 1, lowReviews: 1, gmvBRL: { $round: ['$gmv', 2] },
                shareOfPlatformGmvPct: { $round: [{ $multiply: [100, { $divide: ['$gmv', plat.gmvBRL] }] }, 2] },
                shareOfAllLowReviewsPct: { $round: [{ $multiply: [100, { $divide: ['$lowReviews', plat.lowReviews] }] }, 2] },
                stillHighWhenOnTime: 1 } }]).toArray()[0]);

// ---- 2.5 what flagged sellers sell: embedded items -> referenced products (main category per seller)
show('2.5  Main product category of each flagged seller (items joined to products)', db.orders.aggregate([
  { $match: { status: 'delivered', purchasedAt: { $gte: START, $lt: END }, 'items.sellerId': { $in: flaggedIds } } },
  { $unwind: '$items' }, { $match: { 'items.sellerId': { $in: flaggedIds } } },
  { $lookup: { from: 'products', localField: 'items.productId', foreignField: '_id', as: 'p' } },
  { $group: { _id: { seller: '$items.sellerId', category: { $first: '$p.categoryEn' } }, itemsSold: { $sum: 1 } } },
  { $sort: { '_id.seller': 1, itemsSold: -1, '_id.category': 1 } },
  { $group: { _id: '$_id.seller', mainCategory: { $first: '$_id.category' }, itemsInMainCategory: { $first: '$itemsSold' },
              itemsSold: { $sum: '$itemsSold' } } },
  { $group: { _id: '$mainCategory', flaggedSellers: { $sum: 1 } } }, { $sort: { flaggedSellers: -1, _id: 1 } }]).toArray());

// ---- 2.6 reconciliation: per-seller totals across ALL sellers must equal 2.1
show('2.6  Reconciliation: sum over all sellers vs platform totals', (() => {
  var r = db.orders.aggregate([...base,                                  // unrounded per-seller sums
    { $group: { _id: '$sellerId', orders: { $sum: 1 }, low: { $sum: { $cond: ['$low', 1, 0] } }, gmv: { $sum: '$gmv' } } },
    { $group: { _id: null, sellers: { $sum: 1 }, orders: { $sum: '$orders' }, low: { $sum: '$low' }, gmv: { $sum: '$gmv' } } }]).toArray()[0];
  return { sellers: r.sellers, orders: r.orders, lowReviews: r.low, gmvBRL: Math.round(r.gmv * 100) / 100,
           matchesPlatform: r.sellers === plat.sellers && r.orders === plat.reviewedOrders && r.low === plat.lowReviews &&
                            Math.abs(r.gmv - plat.gmvBRL) < 0.01 };
})());
saveOutput('03_problem2_output.txt');
