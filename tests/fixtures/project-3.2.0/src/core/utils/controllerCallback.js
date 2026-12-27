const { makeActorSnapshot } = require("./actorSnapshot");

/**
 * Adapts a framework-agnostic controller to an Express handler.
 *
 * The request handed to controllers is an explicit whitelist — never a spread
 * of `req`. Spreading the Express request would re-introduce every property
 * auth middleware attached, including the raw user object, and would overwrite
 * the actor snapshot below (CLAUDE.md §7.2, §19.3).
 */
function makeControllerCallback(controller) {
  return async (req, res, next) => {
    const request = {
      body: req.body,
      query: req.query,
      params: req.params,
      headers: {
        "content-type": req.get("content-type"),
        referer: req.get("referer"),
        "user-agent": req.get("user-agent"),
      },
      user: makeActorSnapshot(req.user),
      permissions: Array.isArray(req.user?.permissions)
        ? [...req.user.permissions]
        : [],
      files: req.files,
      file: req.file,
      cookies: req.cookies,
      ip: req.ip,
      method: req.method,
      path: req.path,
      protocol: req.protocol,
      correlationId: req.correlationId ?? null,
      log: req.log ?? null,
    };

    try {
      const response = await controller(request);

      if (response?.headers) res.set(response.headers);

      if (response?.clearedCookie) {
        res.clearCookie(response.clearedCookie, {
          httpOnly: true,
          sameSite: "none",
          secure: true,
        });
      }

      if (response?.cookie) {
        res.cookie(response.cookie.name, response.cookie.value, {
          httpOnly: true,
          secure: true,
          sameSite: "none",
          maxAge: 24 * 60 * 60 * 1000,
        });
      }

      return res.status(response.statusCode).json(response.body);
    } catch (error) {
      // A throw here means the controller's own error handling failed.
      // Hand it to the app-level error middleware so one envelope and one
      // logger cover every failure path (§17.2).
      return next(error);
    }
  };
}

module.exports = { makeControllerCallback };
