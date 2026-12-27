const test = require("node:test");
const assert = require("node:assert/strict");
const { service } = require("./fixtures/workflow-service.cjs");

for (const database of ["sqlite", "postgres"])
  for (const runtime of ["go", "node"])
    test(
      runtime +
        " " +
        database +
        " attachment writes honor the reviewed parent version without exposing another creator",
      {
        skip:
          (database === "postgres" && !process.env.KP_PRIVATE_PG_BIN) ||
          (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
      },
      async (t) => {
        const pg = database === "postgres" ? await require("./fixtures/private-postgres.cjs")(t) : null;
        if (pg) await pg.sql("CREATE DATABASE kp_workflow");
        const { server, env, request } = await service(
          t,
          runtime,
          (m) => {
            m.behavior = { recordScope: "creator", files: true };
            m.statuses = [];
            m.fields = [m.fields[0]];
          },
          pg,
        );
        const claim = await request("owner", "POST", "", { quantity: 1 });
        assert.equal(claim.code, 201);
        const path = "/" + claim.data.claimId;
        const files = path + "/files";
        const send = async (userId, version) => {
          const token = require("jsonwebtoken").sign({ userId, permissions: ["claim:*"] }, env.JWT_SECRET, {
            expiresIn: "2m",
          });
          const form = new FormData();
          form.set("file", new Blob(["reviewed bytes"], { type: "text/plain" }), "review.txt");
          const headers = new Headers({ Authorization: "Bearer " + token });
          if (version !== undefined)
            for (const value of [version].flat()) headers.append("X-Kimepop-Parent-Version", value);
          const r = await fetch(server.origin() + "/api/v1/claims" + files, {
            method: "POST",
            headers,
            body: form,
            redirect: "error",
          });
          await r.arrayBuffer();
          return r.status;
        };
        const changed = await request("owner", "PATCH", path, { quantity: 2, version: 1 });
        assert.equal(changed.code, 200);
        assert.equal(await send("owner", "1"), 409);
        assert.ok([403, 404].includes(await send("different", "1")));
        for (const malformed of ["0", "02", "2.0", "-2", "9007199254740992", ["2", "2"]])
          assert.equal(await send("owner", malformed), 400, "reject " + malformed);
        assert.equal((await request("owner", "GET", files)).data.length, 0);
        assert.equal((await request("owner", "GET", path)).data.version, 2);
        assert.equal(await send("owner", "2"), 201);
        assert.equal(await send("owner", "2"), 409);
        assert.equal((await request("owner", "GET", files)).data.length, 1);
        assert.equal((await request("owner", "GET", path)).data.version, 3);
        assert.equal(await send("owner"), 201);
        assert.equal((await request("owner", "GET", path)).data.version, 4);
      },
    );
