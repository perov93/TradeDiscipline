const MODES=['eod','intraday'];
const PLATFORMS=['wealthcharts','tradovate','rithmic'];
const eastern=new Intl.DateTimeFormat('en-CA',{
  timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'
});
const round=value=>Math.sign(value)*Math.round(Math.abs(value));
const validDate=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
};
const validMoney=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0.01&&value<=100000000&&
  Math.abs(value*100-round(value*100))<0.000001;
const money=value=>typeof value==='string'&&/^\d+(?:\.\d{1,2})?$/.test(value)&&validMoney(Number(value))?Number(value):null;

function parseTracking(body,previous){
  if(body.trackingPresent===undefined)return {};
  if(body.trackingPresent!=='1'||(body.trackingEnabled!==undefined&&body.trackingEnabled!=='on'))return {error:'Invalid account tracking selection.'};
  if(body.trackingEnabled!=='on'){
    const saved=previous&&typeof previous.toObject==='function'?previous.toObject():previous;
    return {value:saved?{...saved,enabled:false}:null};
  }
  if(!['evaluation','funded'].includes(body.type)||typeof body.currency!=='string'||body.currency.toUpperCase()!=='USD')return {error:'Apex tracking is available for USD evaluation and funded accounts only.'};
  if(!MODES.includes(body.trackingMode)||!PLATFORMS.includes(body.trackingPlatform))return {error:'Choose a drawdown mode and trading platform.'};
  if(!validDate(body.trackingStartDate))return {error:'Choose a valid tracking start session date.'};
  if(previous&&previous.phase!==body.type&&body.trackingStartDate<=previous.startDate)return {error:'A different tracker phase needs a later start session date and its own starting balance. Use a separate account to retain the previous attempt.'};
  const startingBalance=money(body.trackingStartingBalance),profitTarget=money(body.trackingProfitTarget),drawdown=money(body.trackingDrawdown);
  if(startingBalance===null||profitTarget===null||drawdown===null||drawdown>=startingBalance)return {error:'Enter positive USD amounts with at most two decimal places. Drawdown must be smaller than the starting balance.'};
  return {value:{
    enabled:true,phase:body.type,mode:body.trackingMode,platform:body.trackingPlatform,startDate:body.trackingStartDate,
    startingBalance,profitTarget,drawdown
  }};
}

function trackingSessionDate(date){
  const parts=Object.fromEntries(eastern.formatToParts(date).map(part=>[part.type,part.value]));
  const key=`${parts.year}-${parts.month}-${parts.day}`;
  if(Number(parts.hour)<17)return key;
  const next=new Date(`${key}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate()+1);
  return next.toISOString().slice(0,10);
}

function accountTrackingFor(account,trades,asOf=new Date()){
  const config=account.tracking;
  if(!config||!config.enabled)return null;
  if(!['evaluation','funded'].includes(config.phase)||!MODES.includes(config.mode)||!PLATFORMS.includes(config.platform)||
    !validDate(config.startDate)||![config.startingBalance,config.profitTarget,config.drawdown].every(validMoney)||
    config.drawdown>=config.startingBalance||account.currency!=='USD')return {error:'Account tracker configuration is invalid. Review this account in Settings.'};
  if(!(asOf instanceof Date)||!Number.isFinite(asOf.getTime()))return {error:'The tracker calculation date is invalid.'};
  const currentSession=trackingSessionDate(asOf);
  const starting=round(config.startingBalance*100),distance=round(config.drawdown*100);
  const target=starting+round(config.profitTarget*100);
  const cap=config.phase==='funded'?starting+10000:config.platform==='tradovate'?Infinity:target;
  const records=[];
  for(const trade of trades){
    if(!Array.isArray(trade.accounts)||!trade.accounts.some(item=>item&&String(item.accountId)===String(account._id)))continue;
    const timestamp=trade.occurredAt??trade.createdAt;
    if(!(timestamp instanceof Date)&&typeof timestamp!=='string'&&typeof timestamp!=='number')return {error:'A linked trade has an invalid journal date. Correct it before using the tracker.'};
    const date=new Date(timestamp);
    if(!Number.isFinite(date.getTime()))return {error:'A linked trade has an invalid journal date. Correct it before using the tracker.'};
    if(date>asOf)continue;
    const session=trackingSessionDate(date);
    if(session<config.startDate)continue;
    if(trade.currency!=='USD'||!Number.isFinite(trade.pnl)||!Number.isInteger(trade.accountCount)||trade.accountCount<1||
      trade.accountCount>100||trade.accountCount!==trade.accounts.length||trade.accounts.some(item=>!item||!item.accountId)||
      new Set(trade.accounts.map(item=>String(item.accountId))).size!==trade.accountCount)return {error:'A linked trade has incompatible currency, P&L or account count. Correct it before using the tracker.'};
    records.push({trade,date,session,share:round(round(trade.pnl*100)/trade.accountCount)});
  }
  records.sort((a,b)=>a.date-b.date||String(a.trade._id).localeCompare(String(b.trade._id)));
  let balance=starting,peak=starting,threshold=starting-distance,lastSession=null,firstBreach=null,firstTarget=null,processed=0;
  const days=new Set();
  const calendarDays=date=>Math.max(0,Math.round((Date.parse(`${date}T00:00:00Z`)-Date.parse(`${config.startDate}T00:00:00Z`))/86400000)+1);
  const trail=()=>{peak=Math.max(peak,balance);threshold=Math.min(cap,peak-distance)};
  for(const record of records){
    if(config.mode==='eod'&&lastSession&&lastSession!==record.session)trail();
    balance+=record.share;
    if(!Number.isSafeInteger(balance))return {error:'Journal totals exceed the tracker calculation range.'};
    if(config.mode==='intraday')trail();
    processed++;
    days.add(record.session);
    const milestone=()=>({date:record.session,savedAt:record.date.toISOString(),trades:processed,tradingDays:days.size,calendarDays:calendarDays(record.session)});
    if(!firstBreach&&balance<=threshold)firstBreach=milestone();
    if(config.phase==='evaluation'&&!firstTarget&&balance>=target)firstTarget=milestone();
    lastSession=record.session;
  }
  // Today's closing balance cannot move an EOD threshold until the next session.
  if(config.mode==='eod'&&lastSession&&lastSession<currentSession)trail();
  return {
    status:firstBreach?'breached':firstTarget?'target-reached':currentSession<config.startDate?'not-started':records.length?'tracking':'no-trades',
    balance:balance/100,threshold:threshold/100,buffer:(balance-threshold)/100,net:(balance-starting)/100,
    peak:peak/100,target:config.phase==='evaluation'?target/100:null,
    targetRemaining:config.phase==='evaluation'?Math.max(0,target-balance)/100:null,
    progress:config.phase==='evaluation'?Math.max(0,Math.min(100,(balance-starting)/(target-starting)*100)):null,
    cap:Number.isFinite(cap)?cap/100:null,count:records.length,tradingDays:days.size,calendarDays:calendarDays(currentSession),
    firstBreach,firstTarget,lastSession
  };
}

module.exports={MODES,PLATFORMS,validDate,validMoney,parseTracking,trackingSessionDate,accountTrackingFor};
