/**
 * Creates a user, hashing the supplied password.
 *
 * Generated once from user.spec.js and then yours to edit.
 *
 * The plaintext password is consumed here and never stored, never published
 * on the event, and never returned. `hashPassword` enforces the minimum
 * length independently of the validator, so this holds even if the use case
 * is called directly. `passwordHash` itself never reaches the return value
 * either: `userRepository`'s `defaultProjection` (WITHOUT_SECRETS) is now
 * honoured by every mutating repository method, `create` included, so
 * there is no longer a hand-rolled `delete created.passwordHash` here to
 * forget on the next mutating use case.
 */
module.exports = function buildCreateUser({
  userRepository,
  makeUser,
  eventsHandler,
  UserEvents,
  makeEvent,
  handleServiceError,
  hashPassword,
}) {
  return async function createUser({ actor, data, correlationId = null }) {
    try {
      const { password, ...rest } = data;
      if (process.env.KIMEPOP_ACCOUNT_POLICY !== undefined) {
        const { policy } = require("../../auth/account-policy/config");
        if (typeof password !== "string" || [...password].length < policy.passwordLength) {
          const { ValidationError } = require("../../../core");
          throw new ValidationError("Password does not meet the account policy.", ["password"]);
        }
      }
      const passwordHash = await hashPassword(password);

      const entity = makeUser({
        ...rest,
        email: String(rest.email).toLowerCase().trim(),
        passwordHash,
        createdBy: actor,
        lastModifiedBy: actor,
      });

      const created = await userRepository.create(entity.toObject());

      eventsHandler.publish(
        UserEvents.CREATED,
        makeEvent({
          eventName: UserEvents.CREATED,
          actor,
          entity: created,
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the user");
    }
  };
};
