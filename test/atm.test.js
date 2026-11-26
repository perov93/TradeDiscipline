const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ejs=require('ejs');
const {User}=require('../models');
const {DEFAULT_PRESETS,parsePreset,snapshotPreset,realizedR,presetMetrics,STOP_MANAGEMENT,STOP_MANAGEMENT_LABELS}=require('../lib/atm');

test('example ATM risks and realized R use combined P&L across accounts',()=>{
  assert.deepEqual(DEFAULT_PRESETS.map(p=>snapshotPreset(p).riskPerAccount),[192,200,200,180,240]);
  const normal=snapshotPreset(DEFAULT_PRESETS[2]);
  assert.equal(realizedR(1000,5,normal),1);
  assert.equal(realizedR(-500,5,normal),-0.5);
  assert.equal(realizedR(0,5,normal),0);
  assert.equal(realizedR(100,0,normal),null);
  assert.equal(realizedR(100,1,null),null);
});

test('ATM target rows are validated',()=>{
  const body={name:'Normal ATR',targets:DEFAULT_PRESETS[2].targets.map(target=>({
    contracts:String(target.contracts),takeProfitPoints:String(target.takeProfitPoints),
    stopLossPoints:String(target.stopLossPoints),stopManagement:target.stopManagement
  }))};
  assert.deepEqual(parsePreset(body).value,{name:'Normal ATR',targets:DEFAULT_PRESETS[2].targets});
  const invalidCases=[
    {targets:[]},
    {targets:undefined},
    {targets:[{...body.targets[0],contracts:'1.5'}]},
    {targets:[{...body.targets[0],contracts:'0'}]},
    {targets:[{...body.targets[0],stopLossPoints:'0'}]},
    {targets:[{...body.targets[0],takeProfitPoints:'-1'}]},
    {targets:[{...body.targets[0],stopManagement:'invalid'}]},
    {name:''}
  ];
  for(const overrides of invalidCases){
    assert.ok(parsePreset({...body,...overrides}).error,JSON.stringify(overrides));
  }
});

test('legacy user default presets have stable ids across reads',()=>{
  const data={_id:'507f1f77bcf86cd799439011',email:'a@example.com',passwordHash:'x',name:'A'};
  const first=User.hydrate(data),second=User.hydrate(data);
  assert.deepEqual(first.atmSettings.presets.map(p=>String(p._id)),second.atmSettings.presets.map(p=>String(p._id)));
});

test('preset management is owner scoped and preserves the other presets',async()=>{
  const user=User.hydrate({_id:'507f1f77bcf86cd799439011',email:'a@example.com',passwordHash:'x',name:'A'});
  let saves=0;
  user.save=async()=>{saves++};
  const router=require('../routes/atm')({User:{findById:async id=>id==='owner'?user:null},auth(){},validId:()=>true});
  const handler=path=>router.stack.find(layer=>layer.route?.path===path).route.stack[0].handle;
  const res={redirect(url){this.url=url},sendStatus(status){this.status=status;return this}};
  const next=error=>{throw error};
  const body={name:DEFAULT_PRESETS[2].name,targets:DEFAULT_PRESETS[2].targets};
  const id=String(user.atmSettings.presets[2]._id);
  const req={body:{...body,id,name:'Custom'},session:{user:{id:'owner'}},params:{id}};
  await handler('/preset')(req,res,next);
  assert.equal(user.atmSettings.presets.id(id).name,'Custom');
  assert.equal(user.atmSettings.presets.length,5);
  assert.equal(res.url,'/#settings');
  await handler('/preset')({...req,body:{...body,id:'507f1f77bcf86cd799439099'}},res,next);
  assert.equal(res.status,404);
  await handler('/preset/:id/delete')({...req,session:{user:{id:'other'}}},res,next);
  assert.equal(res.status,401);
  await handler('/preset/:id/delete')(req,res,next);
  assert.equal(user.atmSettings.presets.length,4);
  assert.equal(saves,2);
  assert.equal(res.url,'/#settings');
});

test('trade ATM snapshots survive preset changes and USD is required',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8');
  const routes=source.slice(source.indexOf("app.post('/trades',"),source.indexOf("app.get('/trades/:id/images/"));
  const handlers={};
  const preset={...DEFAULT_PRESETS[2],targets:DEFAULT_PRESETS[2].targets.map(target=>({...target}))};
  const user={_id:'owner',limits:{cooldownMinutes:15},atmSettings:{presets:{id:id=>id==='preset'?preset:null}}};
  let trade;
  const state={checks:[],checkTime:null,async save(){}};
  const context={
    app:{post:(route,...args)=>{handlers[route]=args.at(-1)}},auth(){},receiveTradeImages(){},
    requestImages:()=>[],requestVideos:()=>[],discardRequestImages:async()=>{},imageType:()=>'',storedTradeImages:()=>[],storedTradeVideos:()=>[],
    removeStoredImage:async()=>{},maxTradeImages:10,maxTradeVideos:3,validId:id=>id==='preset'||id==='trade',
    parseAccountCount:Number,validTradeTime:()=>true,SESSION_CHOICES:['auto'],resolveTradingSession:()=>'',planFollowUpError:()=>null,
    isChecklistComplete:()=>true,tradingViewSnapshotId:()=>'',recordReturnTo:()=>'/#calendar',snapshotPreset,
    User:{findById:async()=>user},Rule:{find:()=>({select:()=>({lean:async()=>[]})})},stateFor:async()=>state,
    Event:{create:async()=>{}},Trade:{create:async value=>(trade={...value,save:async()=>{}}),findOne:async()=>trade},
    fail:(req,message)=>({message}),console
  };
  vm.runInNewContext(routes,context);
  const body={outcome:'WIN',tradeTime:'09:30',currency:'USD',pnl:'1000',accountCount:'5',session:'auto',followedPlan:'on',atmPreset:'preset'};
  const req={body,session:{user:{id:'owner'}},params:{id:'trade'}};
  const res={redirect(){},sendStatus:status=>({status}),status:status=>({send:message=>({status,message})})};
  const next=error=>{throw error};
  await handlers['/trades'](req,res,next);
  assert.equal(trade.atm.riskPerAccount,200);
  preset.targets.forEach(target=>{target.stopLossPoints*=2});
  assert.equal(trade.atm.riskPerAccount,200);
  const edit={...body,session:'',followedPlan:'yes',atmPreset:'keep'};
  await handlers['/trades/:id/edit']({...req,body:edit},res,next);
  assert.equal(trade.atm.riskPerAccount,200);
  const rejected=await handlers['/trades/:id/edit']({...req,body:{...edit,currency:'EUR'}},res,next);
  assert.match(rejected.message,/USD/);
  await handlers['/trades/:id/edit']({...req,body:{...edit,atmPreset:'preset'}},res,next);
  assert.equal(trade.atm.riskPerAccount,400);
  await handlers['/trades/:id/edit']({...req,body:{...edit,atmPreset:''}},res,next);
  assert.equal(trade.atm,null);
});

test('the Settings ATM presets partial renders risk/reward/R:R and target rows for every preset, without a risk-limit field',async()=>{
  const user=User.hydrate({_id:'507f1f77bcf86cd799439011',email:'a@example.com',passwordHash:'x',name:'A'});
  const result=await ejs.renderFile(path.join(__dirname,'..','views','atm-presets.ejs'),{
    user,csrf:'test-token',presetMetrics,stopManagementOptions:STOP_MANAGEMENT,stopManagementLabels:STOP_MANAGEMENT_LABELS
  });
  assert.match(result,/MNQ ATM PRESETS/);
  assert.match(result,/5 SAVED/);
  assert.match(result,/Normal ATR/);
  assert.match(result,/\$200\.00/);
  assert.match(result,/\+\$405\.00/);
  assert.match(result,/2\.02R/);
  assert.match(result,/TARGET 1/);
  assert.match(result,/TARGET 3/);
  assert.match(result,/Breakeven \+ trail/);
  assert.match(result,/Add ATM preset/);
  assert.match(result,/data-atm-target-template/);
  assert.doesNotMatch(result,/MAX RISK PER TRADE/);
  assert.doesNotMatch(result,/atm\/limit/);
  assert.doesNotMatch(result,/At limit|Above limit|Within limit/);
  assert.match(result,/data-delete-kind="ATM preset" data-delete-name="Normal ATR"/);
  assert.match(result,/<form method="post" id="atmPresetDelete-[0-9a-f]+" action="\/atm\/preset\/[0-9a-f]+\/delete" class="atm-preset-delete"/);
  assert.doesNotMatch(result,/data-confirm="Delete this ATM preset/);
});

test('resetting an ATM editor restores its original target rows and rebinds Remove',()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','public','atm.js'),'utf8');
  const block=source.slice(source.indexOf("document.querySelectorAll('[data-atm-preset-form]')"),source.indexOf("document.querySelectorAll('[data-atm-add-target]')"));
  const row=value=>{
    const button={dataset:{bound:'1'}};
    return {value,querySelector:()=>button,cloneNode:()=>row(value)};
  };
  const container={children:[row(1),row(2),row(3)],replaceChildren(...children){this.children=children}};
  let reset,renumbers=0;
  const bindings=[];
  const form={querySelector:()=>container,addEventListener(type,handler){assert.equal(type,'reset');reset=handler}};
  vm.runInNewContext(block,{
    document:{querySelectorAll:()=>[form]},
    atmBindRemove:item=>bindings.push(item),
    atmRenumberTargets:()=>{renumbers++}
  });
  container.children=[row(99)];
  reset();
  assert.deepEqual(container.children.map(item=>item.value),[1,2,3]);
  assert.equal(bindings.length,3);
  assert.ok(container.children.every(item=>item.querySelector().dataset.bound===undefined));
  const restored=container.children;
  reset();
  assert.notEqual(container.children[0],restored[0]);
  assert.equal(renumbers,2);
});
