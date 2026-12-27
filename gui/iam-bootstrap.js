// Runs inside a trusted, generated Node project. Never pass secrets in argv.
// The unique seed marker and both modules share the same database transaction.
const fs = require("node:fs");
const { createRequire } = require("node:module");
const { randomUUID } = require("node:crypto");
const local = createRequire(process.cwd() + "/package.json");

async function bootstrap() {
  const { mongoose, connectDatabase, disconnectDatabase } = local("./src/db");
  const sql = local("./package.json").kimepop?.database ? local("./src/core/db/sql") : null;
  const { userModel } = local("./src/modules/users/models/userModel");
  const { roleModel } = local("./src/modules/roles/models/roleModel");
  const { auditLogModel } = local("./src/core/audit/auditLog.model");
  const { hashPassword } = local("./src/core/iam/passwords");
  const { ALL_PERMISSIONS } = local("./src/modules/roles/_generated/permissions.registry");
  const seed = local("./src/modules/roles/seed/roles.json");
  const email = process.env.IAM_ADMIN_EMAIL;
  const password = fs.readFileSync(0, "utf8").replace(/\n$/, "");
  if (
    !email ||
    !password ||
    !(sql ? process.env.DATABASE_URL : process.env.MONGO_URI) ||
    !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
    password.length > 4096 ||
    /[\r\n]/.test(password) ||
    [...password].length < 12 ||
    process.env.AUTH_MODE !== "jwt" ||
    Buffer.byteLength(process.env.JWT_SECRET || "") < 32
  )
    throw Error();
  const valid = new Set([...ALL_PERMISSIONS, "*"]);
  if (
    !seed.some((r) => r.name === "administrator" && r.isSystem === true && r.permissions?.includes("*")) ||
    !seed.every((r) => Array.isArray(r.permissions) && r.permissions.every((p) => valid.has(p)))
  )
    throw Error();
  if (process.env.KIMEPOP_ACCOUNT_POLICY !== undefined) {
    const { policy } = local("./src/modules/auth/account-policy/config");
    if ([...password].length < policy.passwordLength) throw Error();
  }
  const passwordHash = await hashPassword(password);
  try {
    await connectDatabase();
    if (sql) {
      await sql.transaction(async (tx) => {
        const users = sql.modelFor(userModel),
          roles = sql.modelFor(roleModel),
          events = sql.modelFor(auditLogModel);
        if ((await users.exists({}).session(tx).exec()) || (await roles.exists({}).session(tx).exec()))
          throw Error();
        await tx("kp_documents").insert({ collection: "_kp_bootstrap", record: "iam", payload: "1" });
        const createdBy = { userId: "bootstrap" };
        const audit = (action, entityType, entityId) =>
          events.create([
            { auditId: randomUUID(), actor: createdBy, action, entityType, entityId, occurredAt: new Date() },
          ]);
        for (const role of seed) {
          const roleId = randomUUID();
          await roles.create([{ ...role, roleId, createdBy }]);
          await audit("IAM_ROLE_CREATED", "role", roleId);
        }
        const userId = randomUUID();
        await users.create([
          { userId, email, fullName: "Administrator", passwordHash, roles: ["administrator"], createdBy },
        ]);
        await audit("IAM_USER_CREATED", "user", userId);
      });
      return;
    }
    await Promise.all([userModel.init(), roleModel.init(), auditLogModel.init()]);
    await mongoose.connection.transaction(async (session) => {
      if ((await userModel.exists({}).session(session)) || (await roleModel.exists({}).session(session)))
        throw Error();
      await mongoose.connection.collection("_kp_bootstrap").insertOne({ _id: "iam" }, { session });
      const createdBy = { userId: "bootstrap" };
      for (const role of seed) {
        const roleId = randomUUID();
        await roleModel.create([{ ...role, roleId, createdBy }], { session });
        await auditLogModel.create(
          [
            {
              auditId: randomUUID(),
              actor: createdBy,
              action: "IAM_ROLE_CREATED",
              entityType: "role",
              entityId: roleId,
              occurredAt: new Date(),
            },
          ],
          { session },
        );
      }
      const userId = randomUUID();
      await userModel.create(
        [{ userId, email, fullName: "Administrator", passwordHash, roles: ["administrator"], createdBy }],
        { session },
      );
      await auditLogModel.create(
        [
          {
            auditId: randomUUID(),
            actor: createdBy,
            action: "IAM_USER_CREATED",
            entityType: "user",
            entityId: userId,
            occurredAt: new Date(),
          },
        ],
        { session },
      );
    });
  } finally {
    await disconnectDatabase();
  }
}
module.exports = bootstrap;
if (require.main === module)
  bootstrap().catch(() => {
    process.exitCode = 1;
  });
