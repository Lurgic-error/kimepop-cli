const { EventHandler } = require("./event");
const { makeEventName, makeEvent } = require("./eventEnvelope");

const eventsHandler = new EventHandler();

module.exports = { eventsHandler, EventHandler, makeEventName, makeEvent };
