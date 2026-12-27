const { UserError } = require("../utils/project");

// Snapshots and ZIPs retain both the bytes and a record for each file. Charge
// paths and metadata as well, so many empty entries cannot bypass the budget.
module.exports = function sourceBudget() {
  let available = 256 << 20;
  return (bytes, name) => {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > 16 << 20)
      throw new UserError(
        "Use a source checkout without large data files. Each file must fit within 16 MiB.",
      );
    available -= bytes + Buffer.byteLength(name) + 1024;
    if (available < 0)
      throw new UserError(
        "Source and file metadata exceed 256 MiB. Exclude build artifacts or split the export.",
      );
  };
};
