// A synthetic local reservation, with no connection to an external system.
module.exports = function configure(module) {
  module.statuses = ["available", "reserved", "failed", "used"];
  module.behavior.transitions = {
    available: ["reserved"], reserved: ["failed", "used"], failed: ["available"], used: [],
  };
  const edge = (from, to, decision) => ({
    from, to, decision, permission: "claims:" + decision, independent: true, reason: true,
  });
  module.behavior.workflowPolicy.guards = [
    edge("available", "reserved", "perform"),
    { ...edge("reserved", "failed", "reportFailure"), role: "operations" },
    { ...edge("failed", "available", "compensate"), guidance: "Confirm availability in this service." },
  ];
};
