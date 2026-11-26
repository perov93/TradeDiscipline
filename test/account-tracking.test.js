const test=require('node:test');
const assert=require('node:assert/strict');
const {accountTrackingFor,trackingSessionDate}=require('../lib/account-tracking');
const id='507f1f77bcf86cd799439011',other='507f1f77bcf86cd799439012';
const account=(config={})=>({_id:id,type:'evaluation',currency:'USD',tracking:{
  enabled:true,phase:'evaluation',mode:'eod',platform:'wealthcharts',startDate:'2026-01-05',
  startingBalance:50000,profitTarget:3000,drawdown:2000,...config
}});
const trade=(createdAt,pnl,count=1)=>({_id:createdAt,createdAt:new Date(createdAt),pnl,currency:'USD',accountCount:count,
  accounts:[{accountId:id},...(count===2?[{accountId:other}]:[])]});
const calculate=(config,records,asOf='2026-01-08T15:00:00Z')=>accountTrackingFor(account(config),records,new Date(asOf));

test('EOD waits for the next Eastern session, then enforces the prior closing threshold at equality',()=>{
  const records=[trade('2026-01-05T15:00:00Z',1000),trade('2026-01-05T18:00:00Z',1000)];
  const open=calculate({},records,'2026-01-05T21:59:59Z');
  assert.equal(open.balance,52000);
  assert.equal(open.threshold,48000);
  assert.equal(calculate({},records,'2026-01-05T22:00:00Z').threshold,50000);
  records.push(trade('2026-01-06T15:00:00Z',-2000),trade('2026-01-07T15:00:00Z',1000));
  const result=calculate({},records);
  assert.equal(result.status,'breached');
  assert.equal(result.balance,51000);
  assert.equal(result.threshold,50000);
  assert.deepEqual(result.firstBreach,{date:'2026-01-06',savedAt:'2026-01-06T15:00:00.000Z',trades:3,tradingDays:2,calendarDays:2});
});

test('EOD ignores profitable intraday peaks and never lowers a threshold on losing days',()=>{
  const records=[trade('2026-01-05T15:00:00Z',4000),trade('2026-01-05T18:00:00Z',-2000),
    trade('2026-01-06T15:00:00Z',-500),trade('2026-01-07T15:00:00Z',100)];
  const result=calculate({},records);
  assert.equal(result.balance,51600);
  assert.equal(result.threshold,50000);
  assert.equal(result.peak,52000);
  assert.equal(result.firstBreach,null);
});

test('selected journal dates drive Eastern sessions and milestones instead of later save dates',()=>{
  const record=trade('2026-01-08T15:00:00Z',3000);
  record.occurredAt=new Date('2026-01-05T21:30:00Z');
  let result=calculate({},[record]);
  assert.equal(result.firstTarget.date,'2026-01-05');
  assert.equal(result.firstTarget.calendarDays,1);
  assert.equal(record.createdAt.toISOString(),'2026-01-08T15:00:00.000Z');
  record.occurredAt=new Date('2026-01-05T22:30:00Z');
  result=calculate({},[record]);
  assert.equal(result.firstTarget.date,'2026-01-06');
  record.occurredAt='invalid';
  assert.match(calculate({},[record]).error,/invalid journal date/);
});

test('intraday trails closed-result peaks and remembers a threshold touch after recovery',()=>{
  const result=calculate({mode:'intraday'},[
    trade('2026-01-05T15:00:00Z',1000),trade('2026-01-05T16:00:00Z',-2000),trade('2026-01-05T18:00:00Z',500)
  ]);
  assert.equal(result.threshold,49000);
  assert.equal(result.balance,49500);
  assert.equal(result.status,'breached');
  assert.equal(result.firstBreach.trades,2);
  assert.equal(result.firstBreach.calendarDays,1);
});

test('both modes respect evaluation platform caps and the funded starting balance plus $100 cap',()=>{
  for(const mode of ['eod','intraday']){
    const records=[trade('2026-01-05T15:00:00Z',5000),trade('2026-01-06T15:00:00Z',1000)];
    for(const platform of ['wealthcharts','rithmic','tradovate']){
      const evaluation=calculate({mode,platform},records);
      assert.equal(evaluation.threshold,platform==='tradovate'?54000:53000);
      assert.equal(evaluation.cap,platform==='tradovate'?null:53000);
      const funded=calculate({mode,platform,phase:'funded'},records);
      assert.equal(funded.threshold,50100);
      assert.equal(funded.cap,50100);
      assert.equal(funded.target,null);
      assert.equal(funded.firstTarget,null);
      assert.equal(funded.status,'tracking');
    }
  }
});

test('copied entries are evenly estimated without changing combined results or duplicating decisions',()=>{
  const records=[trade('2026-01-05T15:00:00Z',6000,2)];
  const before=JSON.stringify(records);
  const result=calculate({},records);
  assert.equal(result.balance,53000);
  assert.equal(result.net,3000);
  assert.equal(result.progress,100);
  assert.equal(result.count,1);
  assert.equal(result.firstTarget.trades,1);
  assert.equal(result.firstTarget.calendarDays,1);
  assert.equal(result.status,'target-reached');
  assert.equal(JSON.stringify(records),before);
  assert.equal(accountTrackingFor({...account(),_id:other},records,new Date('2026-01-08T15:00:00Z')).balance,53000);
  assert.equal(calculate({},[trade('2026-01-05T15:00:00Z',0.01,2)]).balance,50000.01);
  assert.equal(calculate({},[trade('2026-01-05T15:00:00Z',-0.01,2)]).balance,49999.99);
});

test('future, pre-start, unassigned and other-account entries are not allocated',()=>{
  const records=[
    trade('2026-01-04T15:00:00Z',10000),trade('2026-01-05T15:00:00Z',100),
    trade('2026-01-09T15:00:00Z',10000),
    {...trade('2026-01-05T16:00:00Z',10000),accounts:[{accountId:other}]},
    {...trade('2026-01-05T17:00:00Z',10000),accounts:[],account:'Apex'}
  ];
  const result=calculate({},records);
  assert.equal(result.count,1);
  assert.equal(result.balance,50100);
  assert.equal(calculate({startDate:'2026-01-09'},records).status,'not-started');
  assert.equal(calculate({startDate:'2026-01-09'},records).calendarDays,0);
  assert.equal(accountTrackingFor({...account(),tracking:null},records),null);
  assert.equal(calculate({enabled:false},records),null);
  assert.equal(calculate({},[]).status,'no-trades');
});

test('Eastern session dates and EOD transitions follow DST, not UTC or the user timezone',()=>{
  assert.equal(trackingSessionDate(new Date('2026-01-05T21:59:59Z')),'2026-01-05');
  assert.equal(trackingSessionDate(new Date('2026-01-05T22:00:00Z')),'2026-01-06');
  assert.equal(trackingSessionDate(new Date('2026-07-01T20:59:59Z')),'2026-07-01');
  assert.equal(trackingSessionDate(new Date('2026-07-01T21:00:00Z')),'2026-07-02');
  assert.equal(trackingSessionDate(new Date('2026-03-08T21:00:00Z')),'2026-03-09');
  assert.equal(trackingSessionDate(new Date('2026-11-01T21:00:00Z')),'2026-11-01');
  const records=[trade('2026-07-01T15:00:00Z',1000)];
  assert.equal(calculate({startDate:'2026-07-01'},records,'2026-07-01T20:59:59Z').threshold,48000);
  assert.equal(calculate({startDate:'2026-07-01'},records,'2026-07-01T21:00:00Z').threshold,49000);
  assert.equal(calculate({},[trade('2026-01-04T22:00:00Z',1000)]).count,1);
});

test('invalid linked records and configuration surface errors rather than plausible balances',()=>{
  const record=trade('2026-01-05T15:00:00Z',1000);
  for(const patch of [{createdAt:null},{createdAt:'invalid'},{pnl:NaN},{currency:'EUR'},{accountCount:2},
    {accountCount:2,accounts:[{accountId:id},{accountId:id}]}]){
    assert.ok(calculate({},[{...record,...patch}]).error);
  }
  for(const patch of [{startDate:'2026-02-30'},{drawdown:50000},{startingBalance:0},{profitTarget:0.001},
    {mode:'unknown'},{platform:'unknown'}]){
    assert.ok(calculate(patch,[record]).error);
  }
  assert.ok(accountTrackingFor(account(),[record],new Date('invalid')).error);
});
