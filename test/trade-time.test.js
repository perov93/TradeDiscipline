const test=require('node:test');
const assert=require('node:assert/strict');
const {User,Trade}=require('../models');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {validDate}=require('../lib/account-tracking');
const {SESSION_CHOICES,resolveTradingSession}=require('../lib/market-sessions');
const {planFollowUpError}=require('../lib/checklist');
const {recordReturnTo}=require('../lib/navigation');
const source=fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8');

function dateContext(extra={}){
  const context=vm.createContext({Date,Intl,validDate,...extra});
  vm.runInContext(source.slice(source.indexOf('function dayKey('),source.indexOf('function nextFuturesTradingTime(')),context);
  return context;
}

test('trade entry time accepts valid 24-hour times and leaves legacy records valid',()=>{
  const userId=new User()._id;
  for(const tradeTime of ['00:00','09:05','23:59']){
    const trade=new Trade({user:userId,outcome:'WIN',tradeTime});
    assert.equal(trade.validateSync(),undefined);
  }
  const legacyTrade=new Trade({user:userId,outcome:'WIN'});
  assert.equal(legacyTrade.tradeTime,null);
  assert.equal(legacyTrade.validateSync(),undefined);
});

test('trade entry time rejects malformed and out-of-range values',()=>{
  const userId=new User()._id;
  for(const tradeTime of ['9:05','24:00','12:60']){
    const trade=new Trade({user:userId,outcome:'WIN',tradeTime});
    assert.equal(trade.validateSync().errors.tradeTime.kind,'regexp');
  }
});

test('account count defaults to one and accepts whole values up to 100',()=>{
  const userId=new User()._id;
  const legacyTrade=new Trade({user:userId,outcome:'WIN'});
  assert.equal(legacyTrade.accountCount,1);
  assert.equal(legacyTrade.validateSync(),undefined);
  const multiAccountTrade=new Trade({user:userId,outcome:'WIN',accountCount:5});
  assert.equal(multiAccountTrade.validateSync(),undefined);
});

test('account count rejects values outside the supported whole-number range',()=>{
  const userId=new User()._id;
  for(const accountCount of [0,-1,1.5,101]){
    const trade=new Trade({user:userId,outcome:'WIN',accountCount});
    assert.ok(trade.validateSync().errors.accountCount);
  }
});

test('optional journal dates resolve local dates and reject invalid, future and nonexistent local times',()=>{
  const {parseTradeDate}=dateContext();
  const now=new Date('2026-11-26T14:00:00Z');
  assert.equal(parseTradeDate('2020-06-04','00:30','Europe/Sofia',now).value.toISOString(),'2020-06-03T21:30:00.000Z');
  assert.equal(parseTradeDate('2020-01-06','16:30','America/New_York',now).value.toISOString(),'2020-01-06T21:30:00.000Z');
  assert.equal(parseTradeDate('2024-02-29','12:00','UTC',now).value.toISOString(),'2024-02-29T12:00:00.000Z');
  for(const date of ['2025-02-29','2026-02-30','2026-13-01','2026-1-01',['2020-01-01'],'2026-11-27']){
    assert.match(parseTradeDate(date,'12:00','UTC',now).error,/valid trade date/);
  }
  assert.match(parseTradeDate('2026-03-08','02:30','America/New_York',now).error,/do not exist/);
  assert.match(parseTradeDate('2026-11-26','14:01','UTC',now).error,/future/);
});

test('journal creation and edits persist selected dates separately from save timestamps and preserve blank dates',async()=>{
  const user=new User({name:'Test',timezone:'Europe/Sofia'});
  const handlers={};
  let trade,stateSaves=0,events=0,discarded=0,redirect;
  const state={checks:['rule'],checkTime:new Date(),cooldownUntil:null,async save(){stateSaves++}};
  const context=dateContext({
    app:{post:(route,...args)=>{handlers[route]=args.at(-1)}},auth(){},receiveTradeImages(){},
    requestImages:()=>[],requestVideos:()=>[],discardRequestImages:async()=>{discarded++},
    storedTradeImages:()=>[],storedTradeVideos:()=>[],removeStoredImage:async()=>{},
    maxTradeImages:10,maxTradeVideos:3,validId:()=>true,SESSION_CHOICES,resolveTradingSession,
    planFollowUpError,isChecklistComplete:()=>true,tradingViewSnapshotId:()=>'',recordReturnTo,
    User:{findById:async()=>user},Rule:{find:()=>({select:()=>({lean:async()=>[]})})},stateFor:async()=>state,
    Event:{create:async()=>{events++}},console,
    Trade:{
      async create(values){
        trade=new Trade(values);
        assert.equal(trade.validateSync(),undefined);
        trade.save=async()=>trade;
        return trade;
      },
      findOne:async()=>trade
    },
    fail:(req,error)=>({error})
  });
  vm.runInContext(source.slice(source.indexOf("app.post('/trades',"),source.indexOf("app.get('/trades/:id/images/")),context);
  const body={outcome:'LOSS',tradeTime:'00:30',currency:'USD',pnl:'-10',accountCount:'1',session:'auto',followedPlan:'on'};
  const call=(route,changes={})=>handlers[route]({
    body:{...body,...(route.endsWith('edit')?{session:'London'}:{}),...changes},session:{user:{id:String(user._id)}},params:{id:'trade'}
  },{redirect(url){redirect=url},sendStatus:status=>({status})},error=>{throw error});
  await call('/trades');
  assert.equal(trade.occurredAt,null);
  await call('/trades',{tradeDate:''});
  assert.equal(trade.occurredAt,null);
  const before=Date.now();
  await call('/trades',{tradeDate:'2020-06-04'});
  const savedAt=trade.createdAt.toISOString();
  assert.ok(trade.createdAt.getTime()>=before);
  assert.equal(trade.occurredAt.toISOString(),'2020-06-03T21:30:00.000Z');
  assert.equal(trade.session,resolveTradingSession('auto',trade.occurredAt));
  assert.equal(stateSaves,3);
  assert.equal(events,3);
  assert.ok(state.cooldownUntil.getTime()>Date.now());
  assert.equal(state.checks.length,0);
  await call('/trades/:id/edit',{tradeDate:'2020-06-05',followedPlan:'yes',returnTo:'calendar',returnDate:'2020-06-04'});
  assert.equal(redirect,'/?calendarDate=2020-06-05#calendar');
  assert.equal(trade.occurredAt.toISOString(),'2020-06-04T21:30:00.000Z');
  assert.equal(trade.createdAt.toISOString(),savedAt);
  for(const changes of [{tradeDate:''},{}]){
    await call('/trades/:id/edit',{...changes,followedPlan:'yes'});
    assert.equal(trade.occurredAt.toISOString(),'2020-06-04T21:30:00.000Z');
  }
  await call('/trades/:id/edit',{tradeDate:'',tradeTime:'01:30',followedPlan:'yes'});
  assert.equal(trade.occurredAt.toISOString(),'2020-06-04T22:30:00.000Z');
  for(const route of ['/trades','/trades/:id/edit']){
    const result=await call(route,{tradeDate:'2020-02-30',followedPlan:route.endsWith('edit')?'yes':'on'});
    assert.match(result.error,/valid trade date/);
  }
  assert.equal(discarded,2);
  assert.equal(stateSaves,3,'Editing or rejecting a date must not change discipline state.');
  assert.equal(events,3);
});

test('CSV exports the chosen trade timestamp and retains the original recording timestamp',async()=>{
  let handler,csv;
  const record={createdAt:new Date('2026-11-20T12:00:00Z'),occurredAt:new Date('2020-06-03T21:30:00Z'),tradeTime:'00:30',accountCount:1};
  const context={
    app:{get:(route,...args)=>{handler=args.at(-1)}},auth(){},
    Trade:{find:()=>({sort:()=>({lean:async()=>[record]})})},
    User:{findById:()=>({select:()=>({lean:async()=>({timezone:'Europe/Sofia'})})})},
    tradeAccountLabel:()=>'',realizedR:()=>null
  };
  vm.runInNewContext(source.slice(source.indexOf("app.get('/export',"),source.indexOf('app.use((err, req, res, next)')),context);
  const res={type(){return this},attachment(){return this},send(value){csv=value}};
  await handler({session:{user:{id:'owner'}}},res,error=>{throw error});
  const [header,row]=csv.split('\r\n');
  assert.ok(header.endsWith(',RecordedAt'));
  assert.ok(row.startsWith('"2020-06-03T21:30:00.000Z","00:30"'));
  assert.ok(row.endsWith('"2026-11-20T12:00:00.000Z"'));
});
