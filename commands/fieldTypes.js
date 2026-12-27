const { FIELD_TYPES } = require("../utils/spec");

// Both the terminal and the local guide use the current generator vocabulary.
module.exports = function fieldTypes() {
  const names = Object.keys(FIELD_TYPES);
  const rows = [names.length + " field types"];
  for (let i = 0; i < names.length; i += 6) rows.push(names.slice(i, i + 6).join("  "));
  return (
    rows.join("\n") +
    "\n" +
    `
Use ! for required fields and [] for arrays.
  --fields 'title:string!,state:enum(open,closed),lines:object(sku:string!,price:money(18,2))[]'
  --fields 'rate:percentage(5,2),mass:quantity(9,3),value:decimal(12,2)'
  --fields 'author:ref(user),source:polymorphicRef(product,supplier),external:objectId'
  --statuses 'draft,approved,cancelled' --fields 'serial:sequence(gapless,reserveUntil:approved,voidOn:cancelled)'
sequence is server-assigned. Tracked numbers require transactional storage.
Use reserveUntil to issue a reservation and voidOn to retire a number with a reason.
secret and encrypted are write-only.
file, image and document require a trusted file resolver. See docs/GUI.md.` +
    "\n"
  );
};
