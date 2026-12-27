const { policy } = require("./config");
const { signin, rotate } = require("./auth");
const { manage } = require("./manage");
const { grantOperations } = require("./assignments");
const { assign } = require("./store");

const errors = {
  400: ["VALIDATION_ERROR", "Check the submitted fields and password policy."],
  401: ["AUTHENTICATION_ERROR", "Check the credentials, verification code or active session."],
  403: ["AUTHORIZATION_ERROR", "This action is unavailable for this account."],
  409: ["CONFLICT_ERROR", "This account changed. Review the current state."],
  503: ["SERVICE_UNAVAILABLE", "Account service unavailable. Check your session before retrying."],
};

module.exports = function mount(router, authenticate, limit) {
  function serve(action, limited = false) {
    return async function accountRequest(req, res) {
      res.set("Cache-Control", "no-store");
      const input = req.body || {};
      let result;
      try {
        if (["login", "passkey-login", "passkey-start"].includes(action))
          result = await signin(action, input);
        else if (action === "refresh") result = await rotate(input);
        else if (Object.hasOwn(grantOperations, action))
          result = await assign(action, req.user, req.accountSession, input);
        else result = await manage(action, req.user.userId, req.accountSession, input);
      } catch (error) {
        // Database and verification errors can contain submitted values.
        // Never log the error object or serialize it into an API response.
        result = { status: error.code === 11000 ? 409 : 503 };
      }
      if (result.status === 200) {
        if (limited && action !== "passkey-start") limit.recordSuccess?.(req);
        return res.json({ success: true, message: "Account request completed.", data: result.data });
      }
      const [code, message] = errors[result.status];
      return res.status(result.status).json({ success: false, message, error: { code, details: [] } });
    };
  }
  router.post("/login", limit, serve("login", true));
  router.post("/refresh", serve("refresh"));
  if (Object.keys(policy.temporaryRoles || {}).length) {
    for (const op of Object.keys(grantOperations)) {
      if (op === "renew-grant" && !policy.reviewDays) continue;
      router.post("/" + op, authenticate, serve(op));
    }
  }
  for (const read of ["sessions", "login-history", "devices", "security"])
    router.get("/" + read, authenticate, serve(read));
  for (const write of ["logout", "logout-all", "end-session", "forget-device"])
    router.post("/" + write, authenticate, serve(write));
  for (const write of [
    "change-password",
    "register-device",
    ...(policy.mfaKey ? ["totp-start", "totp-confirm", "totp-replace"] : []),
  ])
    router.post("/" + write, authenticate, limit, serve(write, true));
  if (policy.passkeyOrigin) {
    for (const write of ["passkey-start", "passkey-login"])
      router.post("/" + write, limit, serve(write, true));
    for (const write of ["passkey-enroll", "passkey-confirm", "passkey-remove"])
      router.post("/" + write, authenticate, limit, serve(write, true));
  }
  return router;
};
