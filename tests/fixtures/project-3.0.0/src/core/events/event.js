const EventEmitter = require("events");

class EventHandler extends EventEmitter {
  constructor() {
    super();
  }

  publish(event, data) {
    return this.emit(event, data);
  }

  subscribe(event, cb) {
    return this.on(event, cb);
  }

  subscribeOnce(event, cb) {
    return this.once(event, cb);
  }

  subscribers(event) {
    return this.listeners(event);
  }

  unsubscribe(event) {
    return this.removeListener(event);
  }
}

module.exports = { EventHandler };
