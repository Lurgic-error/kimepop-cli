/**
 * @swagger
 * components:
 *   responses:
 *     ValidationError:
 *       description: Request payload failed validation.
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ErrorEnvelope' }
 *
 *     AuthenticationError:
 *       description: Authentication required or token expired.
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ErrorEnvelope' }
 *
 *     AuthorizationError:
 *       description: Caller lacks the required permission.
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ErrorEnvelope' }
 *
 *     NotFoundError:
 *       description: Resource not found.
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ErrorEnvelope' }
 *
 *     ConflictError:
 *       description: Conflicting state (e.g. duplicate key).
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ErrorEnvelope' }
 */

module.exports = {};
