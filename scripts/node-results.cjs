const path = require("node:path");
module.exports = async function* results(events) {
  for await (const {type,data} of events) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const {file,line,name,details,skip,todo} = data;
    if (type === "test:fail" || skip || todo) {
      throw Error("Failed, skipped or pending reference test "+file+":"+line+" "+name, {cause:details.error});
    }
    if (details.type !== "suite") {
      const source = path.relative(process.cwd(),file).split(path.sep).join("/");
      yield JSON.stringify([source+":"+line,name])+"\n";
    }
  }
};
