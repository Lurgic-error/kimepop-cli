const { randomUUID } = require("crypto");

/**
 * Validates if a string is a valid UUID v4.
 * Note: crypto doesn't have a built-in 'isUUID' function, 
 * so we use a standard Regex check.
 */
const isUUID = (id) => {
  const regex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return typeof id === "string" && regex.test(id);
};

const ID = Object.freeze({
  createID: randomUUID,
  verifyID: isUUID,
});

module.exports = { ID };