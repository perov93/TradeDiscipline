const {validDate,validMoney,accountTrackingFor,trackingSessionDate}=require('./account-tracking');

const LIFECYCLE_LABELS={
  evaluation:'Evaluation started',passed:'Passed',funded:'Funded',blown:'Blown',closed:'Closed',payout:'Payout received'
};
const calendarDays=(start,end)=>Math.round((Date.parse(`${end}T00:00:00Z`)-Date.parse(`${start}T00:00:00Z`))/86400000)+1;

function journalProgressFor(account,trades,asOf,currentEstimate){
  const events=account.lifecycleEvents||[];
  const funded=events.find(event=>event.kind==='funded');
  const ended=events.find(event=>['blown','closed'].includes(event.kind));
  const linked=trades.filter(trade=>Array.isArray(trade.accounts)&&trade.accounts.some(member=>member&&String(member.accountId)===String(account._id)));
  if(!(asOf instanceof Date)||!Number.isFinite(asOf.getTime()))return {linkedCount:linked.length,phases:[],error:'The lifecycle calculation date is invalid.'};
  const phases=[];
  const configFor=phase=>{
    const stop=phase==='evaluation'?funded||ended:ended;
    if(stop&&stop.trackingSnapshot&&stop.trackingSnapshot.phase===phase)return stop.trackingSnapshot;
    if(account.tracking&&account.tracking.phase===phase)return account.tracking;
    return [...events].reverse().map(event=>event.trackingSnapshot).find(config=>config&&config.phase===phase);
  };
  const fundedConfig=configFor('funded');
  for(const phase of ['evaluation','funded']){
    const stop=phase==='evaluation'?funded||ended:ended;
    const config=configFor(phase);
    if(!config||(!config.enabled&&!stop))continue;
    let endDate=stop?stop.date:null;
    if(phase==='evaluation'&&funded&&!fundedConfig){
      const previous=new Date(`${funded.date}T00:00:00Z`);
      previous.setUTCDate(previous.getUTCDate()-1);
      endDate=previous.toISOString().slice(0,10);
    }
    const cutoff=endDate?new Date(Math.min(asOf.getTime(),Date.parse(`${endDate}T23:59:59.999Z`))):asOf;
    const phaseTrades=phase==='evaluation'&&funded&&fundedConfig?linked.filter(trade=>{
      const tradeAt=new Date(trade.occurredAt??trade.createdAt);
      return !Number.isFinite(tradeAt.getTime())||trackingSessionDate(tradeAt)<fundedConfig.startDate;
    }):linked;
    const savedConfig=typeof config.toObject==='function'?config.toObject():config;
    const estimate=!stop&&config===account.tracking&&currentEstimate!==undefined?currentEstimate:
      accountTrackingFor({_id:account._id,currency:account.currency,tracking:{...savedConfig,enabled:true}},phaseTrades,cutoff);
    phases.push({phase,startDate:config.startDate,through:endDate,config:savedConfig,estimate});
  }
  return {linkedCount:linked.length,phases};
}

function accountLifecycleFor(account,trades,asOf=new Date(),currentEstimate){
  const events=account.lifecycleEvents||[];
  const milestones=events.filter(event=>event.kind!=='payout');
  const status=milestones.length?milestones[milestones.length-1].kind:account.type;
  const started=events.find(event=>event.kind==='evaluation');
  const passed=events.find(event=>event.kind==='passed');
  const funded=events.find(event=>event.kind==='funded');
  const ended=events.find(event=>['blown','closed'].includes(event.kind));
  const payouts=events.filter(event=>event.kind==='payout').sort((a,b)=>a.date.localeCompare(b.date));
  let actions=[];
  if(['evaluation','funded'].includes(account.type)){
    if(!milestones.length)actions=account.type==='evaluation'?['evaluation','passed','blown','closed']:['funded','blown','closed'];
    else actions={evaluation:['passed','blown','closed'],passed:['funded','blown','closed'],funded:['blown','closed']}[status]||[];
    if(funded)actions.push('payout');
  }
  const duration=(start,end)=>start&&end?calendarDays(start.date,end.date):null;
  return {
    status,label:LIFECYCLE_LABELS[status]||status,actions,events,labels:LIFECYCLE_LABELS,
    terminal:['blown','closed'].includes(status),
    daysToPass:duration(started,passed),daysToEnd:duration(funded||started,ended),
    daysToPayout:duration(funded,payouts[0]),
    payoutCount:payouts.length,payoutTotal:payouts.reduce((sum,event)=>sum+Math.round(event.amount*100),0)/100,
    journal:Array.isArray(trades)?journalProgressFor(account,trades,asOf,currentEstimate):null
  };
}

function parseLifecycleEvent(account,body,now=new Date()){
  const summary=accountLifecycleFor(account);
  if(body.confirmed!=='on')return {error:'Confirm this event against your provider records before saving.'};
  if(!summary.actions.includes(body.kind))return {error:'This event is not available for the current confirmed account status. Refresh and review its history.'};
  if(!validDate(body.date)||body.date>now.toISOString().slice(0,10))return {error:'Choose a real event date, no later than today (UTC).'};
  if(typeof body.notes!=='string'||body.notes.trim().length>500)return {error:'Event notes must be at most 500 characters.'};
  if(summary.events.length>=500)return {error:'This account has reached the limit of 500 lifecycle and payout records.'};
  const milestones=summary.events.filter(event=>event.kind!=='payout');
  const last=milestones[milestones.length-1];
  if(body.kind!=='payout'&&last&&body.date<last.date)return {error:'A status event cannot be earlier than the previous confirmed status date.'};
  let amount=null;
  if(body.kind==='payout'){
    const funded=summary.events.find(event=>event.kind==='funded');
    if(body.date<funded.date)return {error:'A payout cannot be dated before confirmed funding.'};
    if(typeof body.amount!=='string'||!/^\d+(?:\.\d{1,2})?$/.test(body.amount)||!validMoney(Number(body.amount)))return {error:'Enter a positive payout amount with at most two decimal places (maximum 100,000,000).'};
    amount=Number(body.amount);
  }
  const tracking=account.tracking;
  return {value:{
    kind:body.kind,date:body.date,notes:body.notes.trim(),amount,recordedAt:now,
    trackingSnapshot:body.kind!=='payout'&&tracking?(typeof tracking.toObject==='function'?tracking.toObject():{...tracking}):null
  }};
}

module.exports={LIFECYCLE_LABELS,accountLifecycleFor,parseLifecycleEvent};
