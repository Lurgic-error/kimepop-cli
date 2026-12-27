// Synthetic prices. These are not published tariff schedules.
const decimal = (required = false) => ({ type:"decimal", precision:20, scale:2, required });
function policy({ version = 1, tolerance = "0.01", reconcile = true, rounding = "halfEven" } = {}) {
  return {
    op:"tierCharge",version,rounding,
    args:["cost","currency","measure",...(reconcile ? ["declared"] : [])],
    rate:{
      currency:"USD",unit:"item",effective:"2023-01-01",
      ...(reconcile ? {tolerance} : {}),
      bands:[{from:"0",bps:500},{from:"20.00",bps:750}],
    },
  };
}
function raw(opts) {
  return { name:"claim",fields:{
    quantity:{type:"integer",required:true},workers:{type:"integer",required:true},
    cost:decimal(true),currency:{type:"string",required:true},measure:{type:"enum",values:["item","hour"],required:true},
    declared:decimal(),
    fee:{...decimal(),computed:policy(opts)},
    portion:{...decimal(),computed:{op:"countShare",args:["quantity","workers"],version:1,rounding:"halfEven"}},
  }};
}
function applyTerms(mod, opts, skip = false) {
  const {fields} = raw(opts);
  mod.fields=Object.entries(fields).map(([name,spec])=>({
    name,type:spec.type,required:!!spec.required,array:false,
    arg:spec.type==="enum" ? spec.values.join(",") : spec.type==="decimal" ? "20,2" : "",
  }));
  mod.statuses=[];
  mod.behavior=skip ? {} : {computed:{fee:fields.fee.computed,portion:fields.portion.computed}};
}
const row = {quantity:1,workers:6,cost:"10.10",currency:"USD",measure:"item",declared:"0.50"};
module.exports = {raw,policy,applyTerms,row};
