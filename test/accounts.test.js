const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const express=require('express');
const ejs=require('ejs');
const {User}=require('../models');
const accountRoutes=require('../routes/accounts');
const {accountIds,resolveAccountSelection,tradeAccountLabel}=require('../lib/account-selection');
const {snapshotPreset,DEFAULT_PRESETS,realizedR}=require('../lib/atm');
const {accountTrackingFor}=require('../lib/account-tracking');
const {accountLifecycleFor}=require('../lib/account-lifecycle');
const id1='507f1f77bcf86cd799439011',id2='507f1f77bcf86cd799439012';
const profiles=[
  {_id:id1,name:'Apex 01',type:'funded',currency:'USD',archived:false},
  {_id:id2,name:'Apex 02',type:'evaluation',currency:'USD',archived:false}
];

test('managed selections derive count, reject foreign/duplicate/mixed currency accounts, and retain archived history',()=>{
  const user={tradingAccounts:profiles.map(account=>({...account}))};
  const body={accountsMode:'managed',accountIds:[id1,id2],currency:'USD',accountCount:'99'};
  const saved=resolveAccountSelection(user,body);
  assert.equal(saved.accountCount,2);
  assert.deepEqual(saved.accounts.map(account=>account.accountId),[id1,id2]);
  assert.equal(accountIds([id1,id1]),null);
  assert.ok(resolveAccountSelection(user,{...body,accountIds:[]}).error);
  assert.ok(resolveAccountSelection(user,{...body,accountIds:['507f1f77bcf86cd799439013']}).error);
  assert.ok(resolveAccountSelection(user,{...body,currency:'EUR'}).error);
  user.tradingAccounts[0].name='Renamed';
  user.tradingAccounts[1].archived=true;
  assert.ok(resolveAccountSelection(user,body).error);
  const retained=resolveAccountSelection(user,body,saved.accounts);
  assert.equal(retained.accounts[0].name,'Apex 01');
  assert.equal(tradeAccountLabel({accounts:retained.accounts},user),'Renamed, Apex 02');
  assert.deepEqual(resolveAccountSelection(user,{accountsMode:'legacy'}),{accounts:[]});
  assert.ok(resolveAccountSelection(user,{accountsMode:'invalid'}).error);
});

test('account and saved-selection routes are owner scoped and never rewrite trade membership',async t=>{
  const users=new Map(['owner','other'].map(id=>{
    const user=new User({name:id,email:`${id}@example.invalid`,passwordHash:'test',tradingAccounts:profiles});
    user.save=async()=>{};
    return [id,user];
  }));
  const sessions=new Map([...users.keys()].map(id=>[id,{user:{id}}]));
  const app=express();
  app.use(express.urlencoded({extended:true}));
  app.use((req,res,next)=>{req.session=sessions.get(req.headers['x-test-user']);next()});
  app.use('/accounts',accountRoutes({
    User:{findById:async id=>users.get(id)},validId:id=>typeof id==='string'&&/^[a-f0-9]{24}$/.test(id),
    auth:(req,res,next)=>req.session?next():res.sendStatus(401)
  }));
  const server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener))});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}/accounts`;
  const post=async(route,body,owner='owner')=>{
    delete sessions.get(owner).error;
    const params=new URLSearchParams();
    Object.entries(body).forEach(([key,value])=>(Array.isArray(value)?value:[value]).forEach(item=>params.append(key,item)));
    return fetch(base+route,{method:'POST',redirect:'manual',headers:{'x-test-user':owner},body:params});
  };
  const otherSnapshot=JSON.stringify(users.get('other'));
  await post('/account',{id:id1,name:'Renamed',type:'funded',currency:'USD',status:'active'});
  assert.equal(users.get('owner').tradingAccounts.id(id1).name,'Renamed');
  assert.equal(JSON.stringify(users.get('other')),otherSnapshot);
  const trackedBody={id:id2,name:'Apex 02',type:'evaluation',currency:'USD',status:'active',
    trackingPresent:'1',trackingEnabled:'on',trackingMode:'eod',trackingPlatform:'tradovate',
    trackingStartDate:'2026-01-05',trackingStartingBalance:'50000',trackingProfitTarget:'3000',trackingDrawdown:'2000'};
  await post('/account',trackedBody);
  const tracked=users.get('owner').tradingAccounts.id(id2);
  assert.equal(tracked.tracking.enabled,true);
  assert.equal(tracked.tracking.platform,'tradovate');
  assert.equal(tracked.tracking.startDate,'2026-01-05');
  assert.equal(users.get('owner').tradingAccounts.id(id1).tracking,null);
  const config=JSON.stringify(tracked.tracking);
  for(const patch of [{trackingMode:'unknown'},{trackingPlatform:'unknown'},{trackingStartDate:'2026-02-30'},
    {trackingStartingBalance:'0'},{trackingProfitTarget:'3.001'},{trackingDrawdown:'50000'},{type:'personal'},{type:'funded'},
    {trackingMode:['eod','intraday']}]){
    await post('/account',{...trackedBody,...patch});
    assert.ok(sessions.get('owner').error);
    assert.equal(JSON.stringify(tracked.tracking),config);
  }
  await post('/account',{id:id2,name:'Apex 02',type:'funded',currency:'USD',status:'active'});
  assert.equal(JSON.stringify(tracked.tracking),config);
  assert.equal(tracked.tracking.phase,'evaluation');
  await post('/account',{...trackedBody,trackingEnabled:undefined});
  assert.ok(sessions.get('owner').error);
  const {trackingEnabled,...disabledBody}=trackedBody;
  await post('/account',disabledBody);
  assert.equal(tracked.tracking.enabled,false);
  assert.equal(tracked.tracking.startDate,'2026-01-05');
  await post('/account',{...trackedBody,trackingMode:'intraday',trackingPlatform:'wealthcharts',trackingStartDate:'2026-01-07'});
  assert.equal(tracked.tracking.enabled,true);
  assert.equal(tracked.tracking.mode,'intraday');
  assert.equal(tracked.tracking.startDate,'2026-01-07');
  await post('/account',{...trackedBody,type:'funded',trackingStartDate:'2026-01-08',trackingStartingBalance:'40000'});
  assert.equal(tracked.tracking.phase,'funded');
  assert.equal(tracked.tracking.startDate,'2026-01-08');
  assert.equal(tracked.tracking.startingBalance,40000);
  assert.equal(JSON.stringify(users.get('other')),otherSnapshot);
  await post('/selection',{name:'Copier',accountIds:[id1,id2]});
  const selection=users.get('owner').accountSelections[0];
  const trade=resolveAccountSelection(users.get('owner'),{accountsMode:'managed',accountIds:[id1,id2],currency:'USD'});
  const history=JSON.stringify(trade);
  await post('/selection',{id:String(selection._id),name:'Copier',accountIds:[id1]});
  assert.equal(selection.accountIds.length,1);
  assert.equal(JSON.stringify(trade),history);
  const forbidden=await post('/selection',{id:String(selection._id),name:'Stolen',accountIds:[id1]},'other');
  assert.equal(forbidden.status,404);
  await post('/account',{id:id2,name:'Apex 02',type:'funded',currency:'USD',status:'archived'});
  await post('/selection',{name:'Invalid',accountIds:[id2]});
  assert.match(sessions.get('owner').error,/active accounts/);
  await post('/account',{id:id1,name:'Renamed',type:'funded',currency:'EUR',status:'active'});
  assert.match(sessions.get('owner').error,/currency cannot be changed/);
  await post('/selection/'+selection._id+'/delete',{});
  assert.equal(users.get('owner').accountSelections.length,0);
  assert.equal(JSON.stringify(trade),history);
  assert.equal(JSON.stringify(users.get('other')),otherSnapshot);
});

test('copied trades save one decision and preserve global cooldown, checklist and ATM R',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8');
  const routes=source.slice(source.indexOf("app.post('/trades',"),source.indexOf("app.get('/trades/:id/images/"));
  const handlers={};
  const user={_id:'owner',limits:{cooldownMinutes:15},tradingAccounts:profiles,atmSettings:{presets:{id:()=>DEFAULT_PRESETS[2]}}};
  const state={checks:['rule'],checkTime:new Date(),async save(){stateSaves++}};
  let creates=0,stateSaves=0,events=0,trade;
  const context={
    app:{post:(route,...args)=>{handlers[route]=args.at(-1)}},auth(){},receiveTradeImages(){},
    requestImages:()=>[],requestVideos:()=>[],discardRequestImages:async()=>{},imageType:()=>'',storedTradeImages:()=>[],storedTradeVideos:()=>[],
    removeStoredImage:async()=>{},maxTradeImages:10,maxTradeVideos:3,validId:()=>true,
    parseAccountCount:Number,validTradeTime:()=>true,SESSION_CHOICES:['auto'],resolveTradingSession:()=>'',planFollowUpError:()=>null,
    isChecklistComplete:()=>true,tradingViewSnapshotId:()=>'',recordReturnTo:()=>'/#calendar',snapshotPreset,resolveAccountSelection,
    User:{findById:async()=>user},Rule:{find:()=>({select:()=>({lean:async()=>[]})})},stateFor:async()=>state,
    Event:{create:async()=>{events++}},Trade:{create:async value=>{creates++;return trade={...value,save:async()=>{}}},findOne:async()=>trade},
    fail:(req,message)=>({message}),console
  };
  vm.runInNewContext(routes,context);
  const body={accountsMode:'managed',accountIds:[id1,id2],accountCount:'99',outcome:'LOSS',tradeTime:'09:30',
    currency:'USD',pnl:'-400',session:'auto',followedPlan:'on',atmPreset:'preset'};
  const req={body,session:{user:{id:'owner'}},params:{id:'trade'}};
  const res={redirect(){},sendStatus:status=>({status}),status:status=>({send:message=>({status,message})})};
  const next=error=>{throw error};
  await handlers['/trades'](req,res,next);
  assert.equal(creates,1);
  assert.equal(stateSaves,1);
  assert.equal(events,1);
  assert.equal(state.checks.length,0);
  assert.equal(state.checkTime,null);
  assert.ok(state.cooldownUntil>Date.now());
  assert.equal(trade.accountCount,2);
  assert.equal(trade.pnl,-400);
  assert.equal(realizedR(trade.pnl,trade.accountCount,trade.atm),-1);
  const previous=JSON.stringify(trade.accounts);
  await handlers['/trades/:id/edit']({...req,body:{...body,accountsMode:undefined,account:'Changed legacy',accountCount:'50',followedPlan:'yes',session:'',atmPreset:'keep'}},res,next);
  assert.equal(JSON.stringify(trade.accounts),previous);
  assert.equal(trade.accountCount,2);
  assert.equal(stateSaves,1);
  const rejected=await handlers['/trades']({...req,body:{...body,accountIds:['507f1f77bcf86cd799439013']}},res,next);
  assert.match(rejected.message,/active trading accounts/);
  assert.equal(creates,1);
});

test('managed account filtering matches IDs and counts a copied decision only once',()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','public','app.js'),'utf8');
  const context={
    selectedAnalysisAccounts:new Set([`managed:${id1}`,`managed:${id2}`]),
    allAnalysisAccountKeys:new Set([`managed:${id1}`,`managed:${id2}`,'account:Apex']),
    analysisAccountLabels:new Map()
  };
  vm.runInNewContext(source.slice(source.indexOf('function getAccountRecords('),source.indexOf('function updateAnalysisAccountSummary(')),context);
  const copied={accounts:profiles.map(account=>({accountId:account._id,name:account.name})),pnl:1000};
  const legacy={account:'Apex',pnl:20};
  assert.deepEqual(Array.from(context.getAccountRecords([copied,legacy])),[copied]);
  context.selectedAnalysisAccounts=new Set([`managed:${id2}`]);
  copied.accounts[1].name='Renamed';
  assert.deepEqual(Array.from(context.getAccountRecords([copied,legacy])),[copied]);
  context.selectedAnalysisAccounts=new Set(['account:Apex']);
  assert.deepEqual(Array.from(context.getAccountRecords([copied,legacy])),[legacy]);
});

test('account forms escape names and expose managed selection without migrating legacy entries',async()=>{
  const user=new User({name:'Owner',email:'owner@example.invalid',passwordHash:'test',
    tradingAccounts:[{...profiles[0],name:'<Apex>'},profiles[1]],accountSelections:[{name:'Copier',accountIds:[id1,id2]}]});
  const form=await ejs.renderFile(path.join(__dirname,'..','views','account-form.ejs'),{user,editing:false});
  assert.match(form,/&lt;Apex&gt;/);
  assert.match(form,/value="managed" selected/);
  assert.match(form,/name="accountIds" multiple/);
  const editor=await ejs.renderFile(path.join(__dirname,'..','views','account-form.ejs'),{user,editing:true});
  assert.match(editor,/value="legacy" selected/);
  user.tradingAccounts.id(id1).archived=true;
  const manager=await ejs.renderFile(path.join(__dirname,'..','views','accounts-manager.ejs'),{user,csrf:'test',preferences:{defaultCurrency:'USD'}});
  const summaries=[...manager.matchAll(/<summary>([\s\S]*?)<\/summary>/g)].map(match=>match[1]);
  for(const id of [id1,id2]){
    const summary=summaries.find(text=>text.includes(`data-account-open="${id}"`));
    assert.match(summary,new RegExp(`<button[^>]+class="outline st-btn st-view-trades"[^>]+data-account-open="${id}"[^>]+aria-haspopup="dialog"[^>]*>VIEW TRADES</button>`));
    assert.match(summary,new RegExp(`<button[^>]+data-account-tracker-open[^>]+aria-controls="accountJournal-${id}"[^>]*>JOURNAL TRACKER</button>`));
    assert.ok(manager.includes(`id="accountJournal-${id}"`));
  }
  assert.match(manager,/SAVE ACCOUNT/);
  assert.match(manager,/Restart the app server to enable saving account tracking/);
  assert.match(manager,/name="trackingPresent" value="1" disabled/);
  assert.match(manager,/SAVE SELECTION/);
  assert.match(manager,/<form[^>]+\/accounts\/selection\/[^>]+data-delete-kind="account selection" data-delete-name="Copier"/);
  const selectionId=String(user.accountSelections[0]._id);
  assert.match(manager,new RegExp(`<summary>[\\s\\S]*?<button[^>]+form="deleteAccountSelection-${selectionId}"[^>]+aria-label="Delete saved selection Copier">DELETE</button>[\\s\\S]*?</summary>`));
  assert.match(manager,new RegExp(`<form[^>]+id="deleteAccountSelection-${selectionId}"[^>]+hidden>`));
});

test('tracker settings render opt-in choices and explicit estimates with validated embedded configuration',async()=>{
  const user=new User({name:'Owner',email:'owner@example.invalid',passwordHash:'test',tradingAccounts:profiles});
  const account=user.tradingAccounts.id(id2);
  account.tracking={enabled:true,phase:'evaluation',mode:'eod',platform:'wealthcharts',startDate:'2026-01-05',
    startingBalance:50000,profitTarget:3000,drawdown:2000};
  assert.equal(user.validateSync(),undefined);
  const records=[{_id:'trade',createdAt:new Date('2026-01-05T15:00:00Z'),pnl:1000,currency:'USD',accountCount:1,accounts:[{accountId:id2}]}];
  const manager=await ejs.renderFile(path.join(__dirname,'..','views','accounts-manager.ejs'),{
    user,csrf:'test',preferences:{defaultCurrency:'USD'},trades:records,
    accountLifecycleFor,
    accountTrackingFor:(profile,trades)=>accountTrackingFor(profile,trades,new Date('2026-01-06T15:00:00Z'))
  });
  assert.match(manager,/st-account-snapshot/);
  assert.match(manager,/\$51,000\.00/);
  assert.match(manager,/\$2,000\.00/);
  assert.match(manager,/Unrecorded unrealized highs\/lows/);
  assert.match(manager,/name="trackingStartDate" value="2026-01-05"/);
  assert.match(manager,/name="trackingStartDate" value=""/);
  assert.match(manager,/data-tracking-controls disabled/);
  assert.match(manager,/<details class="st-account-settings"><summary>Account &amp; tracker settings<\/summary>/);
  assert.equal((manager.match(/class="st-account-snapshot"/g)||[]).length,1,'Only one journal snapshot is rendered for the enabled account.');
  assert.match(manager,new RegExp(`data-account-open="${id2}"[^>]+aria-haspopup="dialog"`));
  const performance=await ejs.renderFile(path.join(__dirname,'..','views','account-performance.ejs'),{
    user,trades:records,accountEstimates:new Map([[id2,accountTrackingFor(account,records,new Date('2026-01-06T15:00:00Z'))]]),
    accountTrackingFor,accountLifecycleFor
  });
  assert.match(performance,/TRADING ACCOUNT STATS/);
  assert.match(performance,/not the selected period/);
  assert.match(performance,/\$51,000\.00/);
  assert.match(performance,/data-account-stats=/);
  assert.match(performance,/Configure tracker rules in Settings/);
  assert.equal((performance.match(/class="st-account-snapshot"/g)||[]).length,1);
  account.tracking.startDate='2026-02-30';
  assert.ok(user.validateSync());
  account.tracking.startDate='2026-01-05';
  account.tracking.drawdown=50000;
  assert.ok(user.validateSync());
});

test('journal selector applies saved accounts, derives count, and restores archived accounts only for their own trade',()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','public','account-selector.js'),'utf8');
  function field(values={}){
    return {listeners:{},addEventListener(type,handler){this.listeners[type]=handler},dispatchEvent(event){this.listeners[event.type]?.(event)},...values};
  }
  const options=profiles.map(account=>({value:account._id,selected:false,disabled:false,dataset:{currency:'USD',archived:'false'}}));
  const accounts=field({options});
  Object.defineProperty(accounts,'selectedOptions',{get:()=>options.filter(option=>option.selected)});
  const mode=field({value:'managed'});
  const savedOption={dataset:{accountIds:JSON.stringify([id1,id2])}};
  const saved=field({value:'copier',selectedOptions:[savedOption]});
  const count=field({value:'5'}),currency=field({value:'EUR'}),error={hidden:true};
  const nodes={
    '[data-accounts-mode]':mode,'select[data-account-ids]':accounts,
    '[data-account-ids]':savedOption,'[data-account-selection]':saved,
    '[data-account-error]':error,'[data-managed-accounts]':{},'[data-legacy-account]':{}
  };
  const form=field({elements:{accountCount:count,currency}});
  const container={closest:()=>form,querySelector:selector=>nodes[selector]};
  vm.runInNewContext(source,{document:{querySelectorAll:()=>[container]},Event:class{constructor(type){this.type=type}}});
  assert.equal(count.value,'0');
  saved.dispatchEvent({type:'change'});
  assert.equal(count.value,'2');
  assert.equal(count.readOnly,true);
  assert.equal(currency.value,'USD');
  options[1].dataset.archived='true';
  saved.value='copier';
  saved.dispatchEvent({type:'change'});
  assert.equal(error.hidden,false);
  assert.match(error.textContent,/archived/);
  form.dispatchEvent({type:'accounts:edit',detail:{accounts:[{accountId:id2}]}});
  assert.equal(mode.value,'managed');
  assert.equal(options[1].disabled,false);
  assert.equal(count.value,'1');
  form.dispatchEvent({type:'accounts:edit',detail:{accounts:[{accountId:id1}]}});
  assert.equal(options[1].disabled,true);
  mode.value='legacy';
  mode.dispatchEvent({type:'change'});
  assert.equal(accounts.disabled,true);
  assert.equal(count.readOnly,false);
  assert.equal(nodes['[data-legacy-account]'].hidden,false);
});