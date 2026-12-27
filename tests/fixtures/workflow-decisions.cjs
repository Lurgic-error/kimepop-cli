// A synthetic intake with an optional correction loop and two controlled exits.
module.exports = function configure(module) {
  module.statuses.push("withdrawn", "cancelled");
  Object.assign(module.behavior.transitions, {
    submitted: ["approved", "returned", "withdrawn", "cancelled"],
    returned: ["submitted"], withdrawn: ["submitted"], cancelled: ["submitted"],
  });
  function declare(from, to, decision, extra) {
    const independent = !["withdraw", "resubmit"].includes(decision);
    module.behavior.workflowPolicy.guards.push({
      from, to, decision, permission: "claims:" + decision, reason: true,
      ...(independent && { independent }), ...extra,
    });
  }
  declare("submitted", "returned", "reject", { guidance: "Correct the evidence and submit it for review." });
  declare("submitted", "withdrawn", "withdraw");
  declare("submitted", "cancelled", "cancel");
  declare("returned", "submitted", "resubmit", { required: ["evidence"] });
  declare("withdrawn", "submitted", "resubmit");
  declare("cancelled", "submitted", "reopen");
};
