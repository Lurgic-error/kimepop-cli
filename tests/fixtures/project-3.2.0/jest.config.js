module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/src"],
  testMatch: ["**/*.test.js"],
  collectCoverageFrom: [
    "src/modules/**/*.js",
    "!src/modules/**/*.test.js",
    "!src/modules/**/_generated/**",
  ],
  verbose: true,
};
