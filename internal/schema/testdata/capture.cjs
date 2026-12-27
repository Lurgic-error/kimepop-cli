// Refresh with Node only when reviewing changes to generators/fieldRules.js.
// Inputs are fixed here. No project-authored declarations are executed.
const {ruleFor}=require('../../../generators/fieldRules')
const {ValidationError}=require('../../../templates/core/builders/errors/types')
const fs=require('node:fs')
const path=require('node:path')
const cases=[]
for(const [type,options,good,invalid] of [
 ['string',{minLength:2,maxLength:4},'code',['a','longer',12,'a ']],
 ['text',{},'note',[1,false]],
 ['email',{},'me@example.org',['a@host','bad',true]],
 ['integer',{min:1,max:4},2,[2.5,0,5,'free']],
 ['number',{min:0,max:1},0.5,[-1,2,'free']],
 ['boolean',{},false,[1,'false']],
 ['date',{},'2026-01-01',['yesterdayX','2026-13-02']],
 ['enum',{values:['red','green']},'red',['blue',1]],
 ['ref',{to:'client'},'abc',[12,{}]],
 ['objectId',{},'665f1c2e9a4b1c0012ab34cd',['xyz',false]],
]){
 for(const array of [true,false])for(const required of [true,false]){
 const field={type,...options,array,required}
 const check=Function('props','ValidationError',ruleFor({name:'value',...field},'Item'))
 const values=array?[null,[],[good],good,...invalid.map(v=>[good,v])]:[null,good,...invalid]
 for(const value of values){
 let message=''
 try{check({value},ValidationError)}catch(err){
 if(!(err instanceof ValidationError))throw err
 message=err.message.slice('value '.length)
 }
 cases.push(JSON.stringify({field,value,message}))
 }
 }
}
fs.writeFileSync(path.join(__dirname,'node_rules.jsonl'),cases.join('\n')+'\n')
