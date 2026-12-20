// =====================================================================
// 02_problem1_delivery.js  -  075094 Nirvan Sehgal, Assignment 2 (DBMS)
// PROBLEM 1: Where are deliveries late, and how much does lateness hurt reviews?
//   Stakeholder : Head of Logistics
//   Decision    : which customer states to prioritise for carrier/route improvement
//   Population  : orders with status 'delivered' and a customer delivery date,
//                 purchased 1 Jan 2017 - 31 Aug 2018
//   Metric      : late-delivery rate = late orders / delivered orders (per cent);
//                 an order is late when it reaches the customer on a later calendar
//                 day than the estimated delivery date shown at purchase
// Run:  mongosh --quiet --file mongo/02_problem1_delivery.js   (or paste into Compass)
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
var MIN_ORDERS = 500;   // ranking threshold per state: 95% margin of error about +/- 2.2 points at the 6.8% national rate

// stage 1 ($match) keeps the population; it runs first so the index on {status, purchasedAt} is used
var population = { $match: { status: 'delivered', deliveredAt: { $ne: null }, purchasedAt: { $gte: START, $lt: END } } };
// stage 2 ($addFields) derives lateness: calendar days between estimate and actual delivery (> 0 = late)
var lateness = { $addFields: { daysLate: { $dateDiff: { startDate: '$estimatedAt', endDate: '$deliveredAt', unit: 'day' } } } };
var isLate = { $gt: ['$daysLate', 0] };

// ---- 1.1 national baseline
var nat = db.orders.aggregate([population, lateness,
  { $group: { _id: null, deliveredOrders: { $sum: 1 }, lateOrders: { $sum: { $cond: [isLate, 1, 0] } } } },
  { $project: { _id: 0, deliveredOrders: 1, lateOrders: 1,
                lateRatePct: { $round: [{ $multiply: [100, { $divide: ['$lateOrders', '$deliveredOrders'] }] }, 2] } } }]).toArray()[0];
show('1.1  Population and national late-delivery rate (Jan 2017 - Aug 2018)', nat);

// ---- 1.2 by customer state: rank only states with enough orders; keep the rest visible
var byState = db.orders.aggregate([population, lateness,
  { $group: { _id: '$customer.state', orders: { $sum: 1 }, late: { $sum: { $cond: [isLate, 1, 0] } },
              daysLateSum: { $sum: { $cond: [isLate, '$daysLate', 0] } } } },
  { $project: { orders: 1, late: 1,
                lateRatePct: { $round: [{ $multiply: [100, { $divide: ['$late', '$orders'] }] }, 2] },
                avgDaysLateWhenLate: { $cond: [{ $gt: ['$late', 0] }, { $round: [{ $divide: ['$daysLateSum', '$late'] }, 1] }, null] },
                shareOfAllLatePct: { $round: [{ $multiply: [100, { $divide: ['$late', nat.lateOrders] }] }, 1] } } },
  { $facet: {
      ranked: [{ $match: { orders: { $gte: MIN_ORDERS } } }, { $sort: { lateRatePct: -1, orders: -1 } }],
      belowThreshold: [{ $match: { orders: { $lt: MIN_ORDERS } } }, { $sort: { orders: -1 } },
                       { $project: { orders: 1, late: 1, lateRatePct: 1 } }],
      reconcile: [{ $group: { _id: null, states: { $sum: 1 }, orders: { $sum: '$orders' }, late: { $sum: '$late' } } },
                  { $project: { _id: 0 } }] } }]).toArray()[0];
show(`1.2  Late-delivery rate by customer state (states with >= ${MIN_ORDERS} orders, highest rate first)`, byState.ranked);
show(`1.2b States below the ${MIN_ORDERS}-order threshold (shown, not ranked)`, byState.belowThreshold);
show('1.2c Reconciliation: state totals must equal 1.1', Object.assign({}, byState.reconcile[0],
  { matchesNational: byState.reconcile[0].orders === nat.deliveredOrders && byState.reconcile[0].late === nat.lateOrders }));

// ---- 1.3 where the late orders are (volume view of the same numbers)
show('1.3  States with the most late orders (top 5 by count)', db.orders.aggregate([population, lateness,
  { $match: { $expr: isLate } },
  { $group: { _id: '$customer.state', lateOrders: { $sum: 1 } } },
  { $sort: { lateOrders: -1 } }, { $limit: 5 },
  { $project: { lateOrders: 1, shareOfAllLatePct: { $round: [{ $multiply: [100, { $divide: ['$lateOrders', nat.lateOrders] }] }, 1] } } }
]).toArray());

// ---- 1.4 satisfaction: latest usable review of each order, late vs on time
var latestReview = { $addFields: { latest: { $arrayElemAt: [{ $filter: { input: '$reviews', as: 'r',
  cond: { $not: { $in: ['created_before_purchase', { $ifNull: ['$$r.qualityFlags', []] }] } } } }, -1] } } };
show('1.4  Review score of late vs on-time orders (latest review per order; score 1-2 = low)', db.orders.aggregate([
  population, lateness, latestReview, { $match: { latest: { $exists: true } } },
  { $group: { _id: { $cond: [isLate, 'late', 'onTime'] }, reviewedOrders: { $sum: 1 }, avgScore: { $avg: '$latest.score' },
              lowReviews: { $sum: { $cond: [{ $lte: ['$latest.score', 2] }, 1, 0] } } } },
  { $project: { reviewedOrders: 1, avgScore: { $round: ['$avgScore', 2] }, lowReviews: 1,
                lowReviewPct: { $round: [{ $multiply: [100, { $divide: ['$lowReviews', '$reviewedOrders'] }] }, 2] } } },
  { $sort: { _id: 1 } }]).toArray());

// ---- 1.5 is it persistent? late rate by purchase month
show('1.5  Late-delivery rate by purchase month', db.orders.aggregate([population, lateness,
  { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$purchasedAt' } }, orders: { $sum: 1 },
              late: { $sum: { $cond: [isLate, 1, 0] } } } },
  { $project: { orders: 1, late: 1, lateRatePct: { $round: [{ $multiply: [100, { $divide: ['$late', '$orders'] }] }, 2] } } },
  { $sort: { _id: 1 } }]).toArray());
saveOutput('02_problem1_output.txt');
