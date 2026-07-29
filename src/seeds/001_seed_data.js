const RESTAURANTS = [
  { name: 'Taquería El Patrón', cuisine: 'Mexican', address: '123 Main St', phone: '555-0101', rating: 4.5, avg_prep_time_minutes: 20 },
  { name: 'Pizza Nova', cuisine: 'Italian', address: '456 Oak Ave', phone: '555-0102', rating: 4.2, avg_prep_time_minutes: 25 },
  { name: 'Sushi Master', cuisine: 'Japanese', address: '789 Pine Rd', phone: '555-0103', rating: 4.8, avg_prep_time_minutes: 35 },
  { name: 'Burger Joint', cuisine: 'American', address: '321 Elm St', phone: '555-0104', rating: 3.9, avg_prep_time_minutes: 15 },
  { name: 'Pad Thai House', cuisine: 'Thai', address: '654 Maple Dr', phone: '555-0105', rating: 4.6, avg_prep_time_minutes: 30 },
  { name: 'Mediterranean Grill', cuisine: 'Mediterranean', address: '987 Cedar Ln', phone: '555-0106', rating: 4.3, avg_prep_time_minutes: 25 },
  { name: 'Dragon Wok', cuisine: 'Chinese', address: '147 Birch St', phone: '555-0107', rating: 4.1, avg_prep_time_minutes: 20 },
  { name: 'Curry Palace', cuisine: 'Indian', address: '258 Spruce Ave', phone: '555-0108', rating: 4.7, avg_prep_time_minutes: 35 },
  { name: 'BBQ Smokehouse', cuisine: 'BBQ', address: '369 Walnut Rd', phone: '555-0109', rating: 4.4, avg_prep_time_minutes: 40 },
  { name: 'Green Bowl', cuisine: 'Healthy', address: '741 Cherry Dr', phone: '555-0110', rating: 4.0, avg_prep_time_minutes: 15 },
];

const RIDERS = [
  { name: 'Carlos M.', phone: '555-1001', vehicle_type: 'motorcycle', status: 'available', rating: 4.8 },
  { name: 'Ana R.', phone: '555-1002', vehicle_type: 'bicycle', status: 'available', rating: 4.9 },
  { name: 'Luis G.', phone: '555-1003', vehicle_type: 'motorcycle', status: 'on_delivery', rating: 4.5 },
  { name: 'María F.', phone: '555-1004', vehicle_type: 'car', status: 'available', rating: 4.7 },
  { name: 'Jorge P.', phone: '555-1005', vehicle_type: 'bicycle', status: 'offline', rating: 4.3 },
  { name: 'Sofía L.', phone: '555-1006', vehicle_type: 'motorcycle', status: 'available', rating: 4.6 },
  { name: 'Diego H.', phone: '555-1007', vehicle_type: 'car', status: 'on_delivery', rating: 4.4 },
  { name: 'Valentina C.', phone: '555-1008', vehicle_type: 'bicycle', status: 'available', rating: 4.8 },
];

const CUSTOMER_NAMES = [
  'Emma Wilson', 'James Brown', 'Olivia Davis', 'Liam Martinez', 'Sophia Anderson',
  'Noah Taylor', 'Isabella Thomas', 'Ethan Jackson', 'Mia White', 'Aiden Harris',
  'Charlotte Clark', 'Lucas Lewis', 'Amelia Robinson', 'Mason Walker', 'Harper Young',
  'Logan Allen', 'Evelyn King', 'Alexander Wright', 'Abigail Scott', 'Daniel Green',
  'Emily Baker', 'Michael Adams', 'Elizabeth Nelson', 'Benjamin Hill', 'Sofia Campbell',
  'Jack Mitchell', 'Aria Roberts', 'Henry Carter', 'Chloe Phillips', 'Sebastian Evans',
  'Luna Turner', 'Owen Parker', 'Penelope Edwards', 'Samuel Collins', 'Layla Stewart',
  'Ryan Sanchez', 'Riley Morris', 'Nathan Rogers', 'Zoey Reed', 'Caleb Cook',
  'Nora Morgan', 'Christian Bell', 'Lily Murphy', 'Dylan Bailey', 'Eleanor Rivera',
  'Gabriel Cooper', 'Hazel Richardson', 'Matthew Cox', 'Violet Howard', 'David Ward',
];

// Shared with the menu_items seed so order line items and the priced menu can
// never drift apart (POST /orders reprices against menu_items).
const { MENU_ITEMS } = require('../lib/menuCatalog');

const STATUSES = ['pending', 'confirmed', 'preparing', 'picked_up', 'delivered', 'cancelled'];
const SPECIAL_INSTRUCTIONS = [
  null, null, null, null, null, // most orders have no special instructions
  'No onions please',
  'Extra spicy',
  'Leave at door',
  'Ring doorbell',
  'Allergic to peanuts',
  'Extra napkins please',
  'No contact delivery',
];

function randomEl(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function randomDate(daysBack) {
  const now = new Date();
  const past = new Date(now.getTime() - daysBack * 24 * 60 * 60 * 1000);
  return new Date(past.getTime() + Math.random() * (now.getTime() - past.getTime()));
}

function generateOrderItems(cuisine) {
  const menu = MENU_ITEMS[cuisine];
  const numItems = Math.floor(Math.random() * 3) + 1;
  const items = [];
  const used = new Set();

  for (let i = 0; i < numItems; i++) {
    let item;
    do {
      item = randomEl(menu);
    } while (used.has(item.name));
    used.add(item.name);
    items.push({ name: item.name, price: item.price, quantity: Math.floor(Math.random() * 2) + 1 });
  }

  return items;
}

exports.seed = async function (knex) {
  // Clean tables. Children first: reviews and idempotency keys reference orders,
  // and re-seeding must not leave keys that would replay a response pointing at
  // an order that no longer exists.
  if (await knex.schema.hasTable('reviews')) await knex('reviews').del();
  if (await knex.schema.hasTable('order_idempotency_keys')) await knex('order_idempotency_keys').del();
  await knex('orders').del();
  await knex('customers').del();
  await knex('riders').del();
  await knex('restaurants').del();

  // Insert restaurants
  const restaurantIds = await knex('restaurants').insert(RESTAURANTS).returning('id');

  // Insert riders
  const riderIds = await knex('riders').insert(RIDERS).returning('id');

  // Insert customers
  const customers = CUSTOMER_NAMES.map((name, i) => ({
    name,
    email: name.toLowerCase().replace(' ', '.') + '@email.com',
    phone: `555-${String(2000 + i).padStart(4, '0')}`,
    address: `${100 + i * 7} ${randomEl(['Main St', 'Oak Ave', 'Pine Rd', 'Elm St', 'Maple Dr'])}`,
  }));
  const customerIds = await knex('customers').insert(customers).returning('id');

  // Generate ~10k orders over the past 90 days
  const orders = [];
  for (let i = 0; i < 10000; i++) {
    const restaurantIdx = Math.floor(Math.random() * RESTAURANTS.length);
    const restaurant = RESTAURANTS[restaurantIdx];
    const orderDate = randomDate(90);
    const status = randomEl(STATUSES);

    const items = generateOrderItems(restaurant.cuisine);
    const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const deliveryFee = 2.99;
    const total = subtotal + deliveryFee;

    const order = {
      restaurant_id: restaurantIds[restaurantIdx].id,
      customer_id: randomEl(customerIds).id,
      rider_id: status !== 'pending' && status !== 'cancelled' ? randomEl(riderIds).id : null,
      status,
      items: JSON.stringify(items),
      subtotal: subtotal.toFixed(2),
      delivery_fee: deliveryFee,
      total: total.toFixed(2),
      special_instructions: randomEl(SPECIAL_INSTRUCTIONS),
      created_at: orderDate,
      updated_at: orderDate,
    };

    // Add timestamps based on status
    if (['confirmed', 'preparing', 'picked_up', 'delivered'].includes(status)) {
      order.confirmed_at = new Date(orderDate.getTime() + 2 * 60 * 1000);
    }
    if (['preparing', 'picked_up', 'delivered'].includes(status)) {
      order.prepared_at = new Date(orderDate.getTime() + (restaurant.avg_prep_time_minutes + 2) * 60 * 1000);
    }
    if (['picked_up', 'delivered'].includes(status)) {
      order.picked_up_at = new Date(orderDate.getTime() + (restaurant.avg_prep_time_minutes + 5) * 60 * 1000);
    }
    if (status === 'delivered') {
      order.delivered_at = new Date(orderDate.getTime() + (restaurant.avg_prep_time_minutes + 25) * 60 * 1000);
    }

    orders.push(order);
  }

  // Insert in batches of 500
  for (let i = 0; i < orders.length; i += 500) {
    await knex('orders').insert(orders.slice(i, i + 500));
  }

  console.log(`Seeded: ${RESTAURANTS.length} restaurants, ${RIDERS.length} riders, ${customers.length} customers, ${orders.length} orders`);
};
