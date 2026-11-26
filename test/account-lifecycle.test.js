const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const express=require('express');
const ejs=require('ejs');
const mongoose=require('mongoose');
const {User}=require('../models');
const accountRoutes=require('../routes/accounts');
const {accountLifecycleFor,parseLifecycleEvent}=require('../lib/account-lifecycle');
const {accountTrackingFor}=require('../lib/account-tracking');
const accountId='507f1f77bcf86cd799439011';
const tracking={enabled:true,phase:'evaluation',mode:'eod',platform:'rithmic',startDate:'2026-01-01',startingBalance:50000,profitTarget:3000,drawdown:2000};
const makeUser=()=>new User({name:'Test',email:'test@example.invalid',passwordHash:'unused',
  tradingAccounts:[{_id:accountId,name:'Attempt',type:'evaluation',currency:'USD',tracking}]});
const body=(kind,date='2026-01-05')=>({kind,date,confirmed:'on',notes:''});
const now=new Date('2026-02-01T12:00:00Z');
const journalTrades=()=>[
  {pnl:3000,createdAt:new Date('2026-01-02T14:00:00Z')},
  {pnl:3000,createdAt:new Date('2026-01-03T14:00:00Z')},
  {pnl:-4000,createdAt:new Date('2026-01-04T14:00:00Z')}
].map((trade,index)=>({...trade,_id:String(index),currency:'USD',accountCount:2,
  accounts:[{accountId,name:'Original name'},{accountId:'507f1f77bcf86cd799439012',name:'Copied account'}]}));

test('journal-linked lifecycle calculates exact milestones without manual events or duplicating copier P&L',()=>{
  const account=makeUser().tradingAccounts[0];
  const trades=journalTrades();
  trades.push({...trades[0],_id:'foreign',pnl:999999,accounts:[{accountId:'507f1f77bcf86cd799439099'}],accountCount:1});
  trades.push({...trades[0],_id:'legacy',pnl:999999,account:'Attempt',accounts:[]});
  const original=JSON.stringify(account);
  const result=accountLifecycleFor(account,trades,now);
  const estimate=result.journal.phases[0].estimate;
  assert.equal(result.journal.linkedCount,3);
  assert.equal(estimate.count,3);
  assert.equal(estimate.net,1000);
  assert.equal(estimate.firstTarget.date,'2026-01-03');
  assert.deepEqual([estimate.firstTarget.calendarDays,estimate.firstTarget.tradingDays,estimate.firstTarget.trades],[3,2,2]);
  assert.deepEqual([estimate.firstBreach.date,estimate.firstBreach.calendarDays,estimate.firstBreach.tradingDays,estimate.firstBreach.trades],['2026-01-04',4,3,3]);
  assert.equal(result.events.length,0);
  assert.equal(JSON.stringify(account),original,'Journal estimates must not confirm outcomes or mutate account history.');
  trades[1].pnl=0;
  assert.equal(accountLifecycleFor(account,trades,now).journal.phases[0].estimate.firstTarget,null);
  const cache=accountTrackingFor(account,trades,now);
  assert.equal(accountLifecycleFor(account,trades,now,cache).journal.phases[0].estimate,cache);
});

test('journal progress preserves ended evaluation and funded phases using snapshots and session boundaries',()=>{
  const account=makeUser().tradingAccounts[0],trades=journalTrades();
  account.lifecycleEvents.push({kind:'passed',date:'2026-01-03',trackingSnapshot:tracking});
  account.lifecycleEvents.push({kind:'funded',date:'2026-01-04',trackingSnapshot:tracking});
  account.type='funded';
  account.tracking={...tracking,phase:'funded',startDate:'2026-01-04'};
  trades[2].createdAt=new Date('2026-01-03T23:00:00Z');
  let phases=accountLifecycleFor(account,trades,now).journal.phases;
  assert.equal(phases.length,2);
  assert.equal(phases[0].estimate.count,2,'A funded-session entry must not leak into evaluation history.');
  assert.equal(phases[0].estimate.firstBreach,null);
  assert.equal(phases[1].estimate.count,1);
  assert.equal(phases[1].estimate.firstBreach.date,'2026-01-04');
  account.lifecycleEvents.push({kind:'blown',date:'2026-01-04',trackingSnapshot:account.tracking.toObject()});
  account.tracking.enabled=false;
  account.archived=true;
  trades.push({...trades[0],_id:'later',createdAt:new Date('2026-01-06T14:00:00Z'),pnl:20000});
  phases=accountLifecycleFor(account,trades,now).journal.phases;
  assert.equal(phases[0].estimate.count,2);
  assert.equal(phases[1].estimate.count,1,'Entries saved after the confirmed phase end must not change its estimates.');
  assert.equal(phases[1].estimate.firstBreach.calendarDays,1);
  const history=JSON.stringify(account.lifecycleEvents);
  trades[0].pnl=0;
  assert.equal(accountLifecycleFor(account,trades,now).journal.phases[0].estimate.firstTarget,null);
  assert.equal(JSON.stringify(account.lifecycleEvents),history);
  const pending=makeUser().tradingAccounts[0];
  pending.lifecycleEvents.push({kind:'funded',date:'2026-01-04',trackingSnapshot:tracking});
  pending.type='funded';
  pending.tracking.enabled=false;
  const past=accountLifecycleFor(pending,journalTrades(),now).journal.phases[0];
  assert.equal(past.through,'2026-01-03');
  assert.equal(past.estimate.count,2,'Without funded rules, evaluation stops before the UTC funding date rather than absorbing funded-day trades.');
});

test('late journal entries stay in their selected evaluation or funded phase rather than their save phase',()=>{
  const account=makeUser().tradingAccounts[0];
  account.lifecycleEvents.push({kind:'funded',date:'2026-01-04',trackingSnapshot:tracking});
  account.type='funded';
  account.tracking={...tracking,phase:'funded',startDate:'2026-01-04',enabled:false};
  account.lifecycleEvents.push({kind:'blown',date:'2026-01-04',trackingSnapshot:account.tracking.toObject()});
  const trades=journalTrades().map(trade=>({...trade,occurredAt:trade.createdAt,createdAt:new Date('2026-01-20T14:00:00Z')}));
  const phases=accountLifecycleFor(account,trades,now).journal.phases;
  assert.equal(phases[0].estimate.count,2);
  assert.equal(phases[0].estimate.firstTarget.date,'2026-01-03');
  assert.equal(phases[1].estimate.count,1);
  assert.equal(phases[1].estimate.firstBreach.date,'2026-01-04');
});

test('journal progress exposes invalid linked data and respects an intentionally disabled live tracker',()=>{
  const account=makeUser().tradingAccounts[0],trades=journalTrades();
  trades[0].currency='EUR';
  assert.match(accountLifecycleFor(account,trades,now).journal.phases[0].estimate.error,/incompatible/);
  account.tracking.enabled=false;
  const progress=accountLifecycleFor(account,trades,now).journal;
  assert.equal(progress.linkedCount,3);
  assert.equal(progress.phases.length,0);
  assert.match(accountLifecycleFor(account,trades,new Date('invalid')).journal.error,/date is invalid/);
});

test('confirmed history preserves snapshots and calculates phase durations and actual payouts separately',()=>{
  const account=makeUser().tradingAccounts[0];
  assert.equal(accountLifecycleFor(account).daysToPass,null);
  for(const [kind,date] of [['evaluation','2026-01-01'],['passed','2026-01-05'],['funded','2026-01-07']]){
    const parsed=parseLifecycleEvent(account,body(kind,date),now);
    assert.equal(parsed.error,undefined);
    account.lifecycleEvents.push(parsed.value);
    if(kind==='funded')account.type='funded';
  }
  account.tracking.startingBalance=45000;
  assert.equal(account.lifecycleEvents[0].trackingSnapshot.startingBalance,50000);
  for(const [date,amount] of [['2026-01-20','100.10'],['2026-01-12','20.20']]){
    account.lifecycleEvents.push(parseLifecycleEvent(account,{...body('payout',date),amount},now).value);
  }
  account.lifecycleEvents.push(parseLifecycleEvent(account,body('blown','2026-01-25'),now).value);
  account.lifecycleEvents.push(parseLifecycleEvent(account,{...body('payout','2026-01-30'),amount:'9.70'},now).value);
  const summary=accountLifecycleFor(account);
  assert.equal(summary.status,'blown');
  assert.equal(summary.daysToPass,5);
  assert.equal(summary.daysToEnd,19);
  assert.equal(summary.daysToPayout,6);
  assert.equal(summary.payoutTotal,130);
  assert.equal(summary.payoutCount,3);
  assert.deepEqual(summary.actions,['payout']);
  assert.equal(account.lifecycleEvents[3].date,'2026-01-20','Summary must not reorder saved history.');
  assert.ok(parseLifecycleEvent(account,body('evaluation'),now).error);
  const failed=makeUser().tradingAccounts[0];
  failed.lifecycleEvents.push(parseLifecycleEvent(failed,body('evaluation','2026-01-01'),now).value);
  failed.lifecycleEvents.push(parseLifecycleEvent(failed,body('blown','2026-01-03'),now).value);
  assert.equal(accountLifecycleFor(failed).daysToEnd,3);
  assert.deepEqual(accountLifecycleFor(failed).actions,[]);
});

test('lifecycle validation rejects unconfirmed, invalid, future and out-of-order events and unsupported payouts',()=>{
  const account=makeUser().tradingAccounts[0];
  for(const patch of [
    {kind:'funded'},{kind:'payout',amount:'100'},{confirmed:undefined},
    {kind:['passed']},{date:'2026-02-30'},{date:'2026-02-02'},
    {date:['2026-01-05']},{notes:['bad']},{notes:'a'.repeat(501)}
  ])assert.ok(parseLifecycleEvent(account,{...body('passed'),...patch},now).error);
  account.lifecycleEvents.push(parseLifecycleEvent(account,body('passed'),now).value);
  assert.equal(accountLifecycleFor(account).daysToPass,null,'A tracker start is not a confirmed evaluation start.');
  assert.ok(parseLifecycleEvent(account,body('evaluation'),now).error);
  assert.ok(parseLifecycleEvent(account,body('funded','2026-01-04'),now).error);
  account.lifecycleEvents.push(parseLifecycleEvent(account,body('funded','2026-01-06'),now).value);
  account.type='funded';
  for(const amount of ['0','-1','1.001','1e2','Infinity','100000001',['10']]){
    assert.ok(parseLifecycleEvent(account,{...body('payout','2026-01-10'),amount},now).error);
  }
  assert.ok(parseLifecycleEvent(account,{...body('payout','2026-01-05'),amount:'10'},now).error);
  assert.ok(parseLifecycleEvent({...account.toObject(),type:'demo'},body('closed'),now).error);
});

test('account events persist across requests, remain owner-scoped and protect completed attempts',async t=>{
  const stores=new Map(['owner','other'].map(id=>[id,makeUser().toObject()]));
  const sessions=new Map(['owner','other'].map(id=>[id,{user:{id}}]));
  let conflict=false;
  const app=express();
  app.use(express.urlencoded({extended:true}));
  app.use((req,res,next)=>{req.session=sessions.get(req.headers['x-test-user']);next()});
  app.use('/accounts',accountRoutes({
    User:{findById:async id=>{
      const doc=User.hydrate(stores.get(id));
      doc.save=async()=>{
        await doc.validate();
        if(conflict){const error=new Error('Concurrent save');error.name='VersionError';throw error;}
        stores.set(id,doc.toObject());
      };
      return doc;
    }},
    validId:id=>typeof id==='string'&&/^[a-f0-9]{24}$/.test(id),
    auth:(req,res,next)=>req.session?next():res.sendStatus(401)
  }));
  const server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener))});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}/accounts`;
  const post=async(route,values,owner='owner')=>{
    delete sessions.get(owner).error;
    return fetch(base+route,{method:'POST',redirect:'manual',headers:{'x-test-user':owner},body:new URLSearchParams(values)});
  };
  const event=async(kind,date,count,patch={})=>post(`/account/${accountId}/event`,{...body(kind,date),eventCount:String(count),...patch});
  const otherSnapshot=JSON.stringify(stores.get('other'));
  const missing=await post('/account/507f1f77bcf86cd799439099/event',{...body('passed'),eventCount:'0'});
  assert.equal(missing.status,404);
  await event('evaluation','2026-01-01',0);
  await event('passed','2026-01-05',1);
  await event('funded','2026-01-06',2);
  let account=stores.get('owner').tradingAccounts[0];
  assert.equal(account.type,'funded');
  assert.equal(account.tracking.enabled,false);
  assert.equal(account.lifecycleEvents[2].trackingSnapshot.enabled,true);
  const history=JSON.stringify(account.lifecycleEvents);
  await event('funded','2026-01-06',2);
  assert.match(sessions.get('owner').error,/history changed/);
  const edit={id:accountId,name:'Renamed',type:'funded',currency:'USD',status:'active'};
  await post('/account',{...edit,type:'evaluation'});
  assert.match(sessions.get('owner').error,/confirmed lifecycle/);
  await post('/account',{...edit,trackingPresent:'1',trackingEnabled:'on',trackingMode:'eod',trackingPlatform:'rithmic',
    trackingStartDate:'2026-01-05',trackingStartingBalance:'50000',trackingProfitTarget:'3000',trackingDrawdown:'2000'});
  assert.match(sessions.get('owner').error,/before the confirmed funding/);
  await post('/account',edit);
  assert.equal(JSON.stringify(stores.get('owner').tradingAccounts[0].lifecycleEvents),history);
  await event('payout','2026-01-10',3,{amount:'100.25'});
  await event('payout','2026-01-10',3,{amount:'100.25'});
  assert.match(sessions.get('owner').error,/history changed/);
  conflict=true;
  await event('blown','2026-01-11',4);
  assert.match(sessions.get('owner').error,/changed while/);
  assert.equal(stores.get('owner').tradingAccounts[0].lifecycleEvents.length,4);
  conflict=false;
  await event('blown','2026-01-11',4);
  account=stores.get('owner').tradingAccounts[0];
  assert.equal(account.archived,true);
  assert.equal(account.tracking.enabled,false);
  assert.equal(accountLifecycleFor(account).status,'blown');
  await post('/account',edit);
  assert.match(sessions.get('owner').error,/must remain archived/);
  await post('/account',{...edit,status:'archived',trackingPresent:'1',trackingEnabled:'on',trackingMode:'eod',trackingPlatform:'rithmic',
    trackingStartDate:'2026-01-06',trackingStartingBalance:'50000',trackingProfitTarget:'3000',trackingDrawdown:'2000'});
  assert.match(sessions.get('owner').error,/cannot be restarted/);
  await event('payout','2026-01-12',5,{amount:'50'});
  assert.equal(accountLifecycleFor(stores.get('owner').tradingAccounts[0]).payoutTotal,150.25);
  assert.equal(JSON.stringify(stores.get('other')),otherSnapshot);
  assert.deepEqual(stores.get('owner').limits,makeUser().toObject().limits);
});

test('lifecycle schema and versioned saves enforce validation and detect concurrent writes',async()=>{
  const isolated=new mongoose.Mongoose();
  const Model=isolated.model('LifecycleVersionTest',User.schema.clone());
  const doc=Model.hydrate({...makeUser().toObject(),__v:7});
  doc.tradingAccounts[0].lifecycleEvents.push(parseLifecycleEvent(doc.tradingAccounts[0],body('passed'),now).value);
  doc.increment();
  let filter,update;
  Model.collection.updateOne=async(query,changes)=>{filter=query;update=changes;return {matchedCount:0}};
  await assert.rejects(doc.save(),error=>error.name==='VersionError');
  assert.equal(filter.__v,7);
  assert.equal(update.$inc.__v,1);
  const invalid=makeUser();
  invalid.tradingAccounts[0].lifecycleEvents.push({kind:'payout',date:'2026-02-30',amount:0});
  assert.ok(invalid.validateSync());
});

test('confirmed history renders escaped permanent records, actions and full-history stats in shared views',async()=>{
  const user=makeUser(),account=user.tradingAccounts[0];
  account.lifecycleEvents.push(parseLifecycleEvent(account,{...body('passed'),notes:'<script>unsafe</script>'},now).value);
  const filename=path.join(__dirname,'..','views','account-lifecycle.ejs');
  const html=await ejs.renderFile(filename,{account,accountLifecycleFor,trades:journalTrades(),csrf:'test',editable:true});
  assert.match(html,/3 trades · 3 sessions/);
  assert.match(html,/Target reached/);
  assert.match(html,/2026-01-03 · 3 days · 2 trades · 2 sessions/);
  assert.match(html,/<details class="st-lifecycle-confirmations">\s*<summary>History &amp; payouts/);
  assert.match(html,/Confirm funded/);
  assert.match(html,/Confirm blown/);
  assert.match(html,/name="eventCount" value="1"/);
  assert.match(html,/name="confirmed" required/);
  assert.match(html,/&lt;script&gt;unsafe&lt;\/script&gt;/);
  assert.doesNotMatch(html,/<script>unsafe/);
  const readonly=await ejs.renderFile(filename,{account,accountLifecycleFor,editable:false});
  assert.match(readonly,/PAYOUTS RECEIVED/);
  assert.doesNotMatch(readonly,/<form/);
  const performance=await ejs.renderFile(path.join(__dirname,'..','views','account-performance.ejs'),{user,accountLifecycleFor});
  assert.match(performance,/CONFIRMED ACCOUNT HISTORY/);
  assert.match(performance,/Passed/);
});

test('compact snapshot shows four metrics and progress, with caveats and settings collapsed and no empty milestone blocks',async()=>{
  const account=makeUser().tradingAccounts[0];
  const filename=path.join(__dirname,'..','views','account-lifecycle.ejs');
  const trades=journalTrades().slice(0,1);
  const html=await ejs.renderFile(filename,{account,accountLifecycleFor,trades,editable:false});
  const visibleTop=html.slice(0,html.indexOf('<details class="st-stats-info">'));
  assert.equal((visibleTop.match(/<strong(?:\s[^>]*)?>/g)||[]).length,4);
  assert.match(visibleTop,/BALANCE/);
  assert.match(visibleTop,/NET P&amp;L/);
  assert.match(visibleTop,/DRAWDOWN BUFFER/);
  assert.match(visibleTop,/TARGET LEFT/);
  assert.match(visibleTop,/\$51,500\.00/);
  assert.match(visibleTop,/value="50"/);
  assert.doesNotMatch(visibleTop,/st-snapshot-milestones|Unrecorded unrealized|Not recorded/);
  assert.match(html,/<details class="st-stats-info">\s*<summary>How it's calculated/);
  assert.doesNotMatch(html,/<details[^>]*\sopen(?:[=>\s])/);
  account.tracking={...tracking,phase:'funded'};
  const funded=await ejs.renderFile(filename,{account,accountLifecycleFor,trades,editable:false});
  assert.match(funded,/THRESHOLD/);
  assert.doesNotMatch(funded,/TARGET LEFT|<progress/);
});

test('compact cards keep current errors and historical breach alerts outside disclosures, without fake off-state values',async()=>{
  const account=makeUser().tradingAccounts[0],filename=path.join(__dirname,'..','views','account-lifecycle.ejs');
  const trades=journalTrades();
  trades[0].currency='EUR';
  let html=await ejs.renderFile(filename,{account,accountLifecycleFor,trades,editable:false});
  assert.match(html.slice(0,html.indexOf('<details')),/role="alert"/);
  assert.doesNotMatch(html,/st-snapshot-metrics/);
  account.tracking.enabled=false;
  html=await ejs.renderFile(filename,{account,accountLifecycleFor,trades,editable:false});
  assert.match(html,/Configure tracker rules in Settings/);
  assert.doesNotMatch(html,/st-snapshot-metrics|<progress/);
  trades[0].currency='USD';
  account.lifecycleEvents.push({kind:'funded',date:'2026-01-06',trackingSnapshot:tracking});
  account.type='funded';
  account.tracking={...tracking,phase:'funded',startDate:'2026-01-06'};
  html=await ejs.renderFile(filename,{account,accountLifecycleFor,trades,editable:false});
  assert.match(html.slice(0,html.indexOf('<details class="st-stats-info st-previous-phases">')),/Earlier evaluation: estimated breach on 2026-01-04/);
  assert.match(html,/<details class="st-stats-info st-previous-phases"><summary>Earlier phases/);
});
