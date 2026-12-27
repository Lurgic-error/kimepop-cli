module.exports = function setup(mod) {
  mod.behavior = { recordScope: "creator", idempotencySeconds: 300 };
  mod.statuses = [];
  mod.fields = [
    { name: "title", type: "string", required: true, array: false, arg: "" },
    mod.fields[0],
    mod.fields[2],
    mod.fields[4],
    { name: "accessToken", type: "string", required: false, array: false, arg: "" },
  ];
};
