// Single source of truth for menu data.
//
// The order seed builds order line items from this map, and the menu_items seed
// builds the priced menu from it. They must agree, because POST /orders now
// reprices every line against menu_items - if the two drifted, historical orders
// would reference items that are no longer purchasable.

const MENU_ITEMS = {
  Mexican: [
    { name: 'Tacos al Pastor (3)', price: 8.99 }, { name: 'Burrito Supreme', price: 11.99 },
    { name: 'Quesadilla', price: 7.99 }, { name: 'Nachos Grande', price: 9.99 },
    { name: 'Enchiladas Verdes', price: 12.99 }, { name: 'Guacamole & Chips', price: 6.99 },
  ],
  Italian: [
    { name: 'Margherita Pizza', price: 13.99 }, { name: 'Pepperoni Pizza', price: 15.99 },
    { name: 'Pasta Carbonara', price: 14.99 }, { name: 'Garlic Bread', price: 4.99 },
    { name: 'Caesar Salad', price: 8.99 }, { name: 'Tiramisu', price: 7.99 },
  ],
  Japanese: [
    { name: 'Salmon Roll (8pc)', price: 12.99 }, { name: 'Spicy Tuna Roll', price: 11.99 },
    { name: 'Ramen Tonkotsu', price: 15.99 }, { name: 'Edamame', price: 4.99 },
    { name: 'Gyoza (6pc)', price: 7.99 }, { name: 'Tempura Combo', price: 16.99 },
  ],
  American: [
    { name: 'Classic Burger', price: 10.99 }, { name: 'Cheeseburger Deluxe', price: 12.99 },
    { name: 'Chicken Wings (12pc)', price: 13.99 }, { name: 'Fries', price: 4.99 },
    { name: 'Milkshake', price: 5.99 }, { name: 'Onion Rings', price: 5.99 },
  ],
  Thai: [
    { name: 'Pad Thai', price: 13.99 }, { name: 'Green Curry', price: 14.99 },
    { name: 'Tom Yum Soup', price: 9.99 }, { name: 'Spring Rolls (4pc)', price: 6.99 },
    { name: 'Mango Sticky Rice', price: 7.99 }, { name: 'Thai Iced Tea', price: 3.99 },
  ],
  Mediterranean: [
    { name: 'Falafel Plate', price: 11.99 }, { name: 'Lamb Shawarma', price: 14.99 },
    { name: 'Hummus & Pita', price: 7.99 }, { name: 'Greek Salad', price: 9.99 },
    { name: 'Kebab Platter', price: 16.99 }, { name: 'Baklava', price: 5.99 },
  ],
  Chinese: [
    { name: 'Kung Pao Chicken', price: 13.99 }, { name: 'Fried Rice', price: 10.99 },
    { name: 'Lo Mein', price: 11.99 }, { name: 'Dumplings (8pc)', price: 8.99 },
    { name: 'Sweet & Sour Pork', price: 13.99 }, { name: 'Egg Drop Soup', price: 4.99 },
  ],
  Indian: [
    { name: 'Butter Chicken', price: 15.99 }, { name: 'Palak Paneer', price: 13.99 },
    { name: 'Naan Bread (2pc)', price: 3.99 }, { name: 'Biryani', price: 14.99 },
    { name: 'Samosa (3pc)', price: 6.99 }, { name: 'Mango Lassi', price: 4.99 },
  ],
  BBQ: [
    { name: 'Brisket Plate', price: 18.99 }, { name: 'Pulled Pork Sandwich', price: 12.99 },
    { name: 'Ribs Half Rack', price: 19.99 }, { name: 'Coleslaw', price: 3.99 },
    { name: 'Mac & Cheese', price: 5.99 }, { name: 'Cornbread', price: 3.99 },
  ],
  Healthy: [
    { name: 'Açaí Bowl', price: 11.99 }, { name: 'Quinoa Salad', price: 12.99 },
    { name: 'Green Smoothie', price: 7.99 }, { name: 'Avocado Toast', price: 9.99 },
    { name: 'Protein Bowl', price: 13.99 }, { name: 'Fresh Juice', price: 5.99 },
  ],
};

const CATEGORY_HINTS = [
  [/tea|juice|smoothie|lassi|milkshake/i, 'drinks'],
  [/tiramisu|baklava|sticky rice|açaí/i, 'desserts'],
  [/fries|onion rings|coleslaw|cornbread|mac & cheese|garlic bread|naan|edamame|hummus|chips|salad|soup|spring rolls|samosa|dumplings|gyoza/i, 'sides'],
];

const categoryFor = (name) => CATEGORY_HINTS.find(([re]) => re.test(name))?.[1] ?? 'mains';

module.exports = { MENU_ITEMS, categoryFor };
