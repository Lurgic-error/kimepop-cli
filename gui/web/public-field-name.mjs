// Public source summaries exclude identity and credential paths at every depth.
const credential = /password|passphrase|credential|token|secret|privatekey|apikey|authorization|encrypted|sensitive|passkey|recoverycode|^otp$|mfakey|deliverykey|cookie|keymaterial|verifier/i;
const identity = /^(?:iam|users?|(?:user)?roles?|permissions?|sessions?|accounts?|credentials?|auth(?:entication)?)$/i;
export const publicName = (value) => {
  if (typeof value !== "string" || !/^[a-z][a-z0-9_]*$/i.test(value)) return false;
  const name = value.replaceAll("_", "");
  return !identity.test(name) && !credential.test(name);
};
