/**
 * Writing a spec author's value into the YAML of a `@swagger` comment.
 *
 * Two grammars are in the way of a free-text value. YAML: an unquoted scalar
 * may not contain ": " or " #", nor start with most punctuation, and
 * swagger-jsdoc answers a block it cannot parse by dropping it with only a
 * console warning — a module description with a colon in it once removed the
 * module's tag from the document that way. JavaScript: an asterisk
 * immediately followed by a slash closes the comment the YAML lives in and
 * leaves the rest of the file as code. A cron expression, a glob and a path
 * are all plausible values that contain one.
 *
 * So a value is written as JSON — a JSON string is a YAML double-quoted
 * scalar, and JSON at large is YAML flow syntax — with the slash of any
 * comment terminator escaped. A backslash-escaped slash is a valid escape in
 * both, so swagger-jsdoc reads the original value back unchanged.
 */
function escapeCommentBreakout(json) {
  return json.replace(/\*\//g, "*\\/");
}

function stringifyForSwaggerComment(value, space) {
  return escapeCommentBreakout(JSON.stringify(value, null, space));
}

module.exports = { stringifyForSwaggerComment };
