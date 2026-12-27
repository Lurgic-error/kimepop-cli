/* kimepop:generated — do not edit.
   Derived from task.spec.js. Re-run `kimepop generate` after changing it. */

const express = require("express");
const request = require("supertest");

const { buildMakeRoutes } = require("../../../../core");
const { authorize } = require("../../../../core/utils/authorize");
const { permissions } = require("../../policies");
const { taskControllers } = require("../../controllers");
const { actionControllers, actionRoutes } = require("../../_generated/actions");

const EXPECTED_ROUTES = [
  ["get", "/", "task:read"],
  ["get", "/:taskId", "task:read"],
  ["post", "/bulk", "task:create"],
  ["post", "/", "task:create"],
  ["patch", "/bulk", "task:update"],
  ["patch", "/:taskId", "task:update"],
  ["patch", "/bulk/archive", "task:archive"],
  ["patch", "/:taskId/archive", "task:archive"],
  ["patch", "/bulk/restore", "task:restore"],
  ["patch", "/:taskId/restore", "task:restore"],
  ["delete", "/bulk", "task:delete"],
  ["delete", "/:taskId", "task:delete"],
];

function mount({ user } = {}) {
  const app = express();
  app.use(express.json());
  if (user) app.use((req, _res, next) => { req.user = user; next(); });

  const router = buildMakeRoutes({
    controllers: { ...taskControllers, ...actionControllers },
    actions: actionRoutes,
    makeControllerCallback: () => (_req, res) => res.status(200).json({ ok: true }),
    idField: "taskId",
    entityName: "Task",
    entityPlural: "Tasks",
    policies: { permissions },
    authorize,
  });

  app.use("/", router);
  return app;
}

describe("task routes — derived from the spec", () => {
  it("registers exactly the routes the spec declares", () => {
    const router = buildMakeRoutes({
      controllers: { ...taskControllers, ...actionControllers },
      actions: actionRoutes,
      makeControllerCallback: () => (_req, res) => res.end(),
      idField: "taskId",
      entityName: "Task",
      entityPlural: "Tasks",
      // As at runtime: a controller whose action declares no permission is not routed.
      policies: { permissions },
      authorize,
    });

    const registered = router.stack
      .filter((layer) => layer.route)
      .map((layer) => [Object.keys(layer.route.methods)[0], layer.route.path]);

    expect(registered).toEqual(EXPECTED_ROUTES.map(([m, p]) => [m, p]));
  });

  it("registers /bulk before /:taskId within each HTTP method", () => {
    // Express matches in registration order, so a literal /bulk must be
    // registered before the /:taskId pattern for the same method —
    // otherwise "bulk" is swallowed as an identifier. Only the bare
    // /:taskId path can swallow it; /:taskId/status cannot.
    const byMethod = EXPECTED_ROUTES.reduce((acc, [method, p], index) => {
      (acc[method] ||= []).push({ path: p, index });
      return acc;
    }, {});

    for (const routes of Object.values(byMethod)) {
      const bulk = routes.find((r) => r.path.startsWith("/bulk"));
      const param = routes.find((r) => r.path === "/:taskId");
      if (bulk && param) expect(bulk.index).toBeLessThan(param.index);
    }
  });

  describe.each(EXPECTED_ROUTES)("%s %s", (method, path, permission) => {
    const url = path.replace(/:[A-Za-z]+/g, "sample-id");

    it("answers 401 without an authenticated user", async () => {
      const res = await request(mount())[method](url).send({});
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({
        success: false,
        error: { code: "AUTHENTICATION_ERROR" },
      });
    });

    it(`answers 403 without ${permission}`, async () => {
      const app = mount({ user: { userId: "u1", permissions: ["some:other"] } });
      const res = await request(app)[method](url).send({});
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("AUTHORIZATION_ERROR");
    });

    it(`allows a caller holding ${permission}`, async () => {
      const app = mount({ user: { userId: "u1", permissions: [permission] } });
      const res = await request(app)[method](url).send({});
      expect(res.status).toBe(200);
    });
  });
});
