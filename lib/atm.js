const STOP_MANAGEMENT=['stop','breakeven','trail'];
const STOP_MANAGEMENT_LABELS={stop:'Stop',breakeven:'Breakeven',trail:'Breakeven + trail'};
const MAX_TARGETS=20;

const DEFAULT_PRESETS=[
  {name:'Strat 1',targets:[
    {contracts:12,takeProfitPoints:20,stopLossPoints:8,stopManagement:'stop'}
  ]},
  {name:'Strat 2',targets:[
    {contracts:10,takeProfitPoints:15,stopLossPoints:10,stopManagement:'stop'}
  ]},
  {name:'Normal ATR',targets:[
    {contracts:5,takeProfitPoints:22.5,stopLossPoints:10,stopManagement:'stop'},
    {contracts:3,takeProfitPoints:30,stopLossPoints:10,stopManagement:'breakeven'},
    {contracts:2,takeProfitPoints:0,stopLossPoints:10,stopManagement:'trail'}
  ]},
  {name:'High ATR',targets:[
    {contracts:3,takeProfitPoints:45,stopLossPoints:15,stopManagement:'stop'},
    {contracts:2,takeProfitPoints:60,stopLossPoints:15,stopManagement:'breakeven'},
    {contracts:1,takeProfitPoints:0,stopLossPoints:15,stopManagement:'trail'}
  ]},
  {name:'Extreme ATR',targets:[
    {contracts:2,takeProfitPoints:67.5,stopLossPoints:30,stopManagement:'stop'},
    {contracts:1,takeProfitPoints:90,stopLossPoints:30,stopManagement:'breakeven'},
    {contracts:1,takeProfitPoints:0,stopLossPoints:30,stopManagement:'trail'}
  ]}
];

// Risk assumes every contract is stopped out at its own stop-loss distance before any target is reached.
// Reward only counts targets with a take-profit distance; a 0-point target is a running/trailing position with no fixed payout.
function presetMetrics(preset){
  const targets=(preset && preset.targets) || [];
  let quantity=0,riskPerAccount=0,rewardPerAccount=0,runningQuantity=0;
  for(const target of targets){
    const contracts=Number(target.contracts)||0;
    quantity+=contracts;
    riskPerAccount+=contracts*(Number(target.stopLossPoints)||0)*2;
    if(Number(target.takeProfitPoints)>0)rewardPerAccount+=contracts*Number(target.takeProfitPoints)*2;
    else runningQuantity+=contracts;
  }
  return{
    quantity,riskPerAccount,rewardPerAccount,runningQuantity,
    rewardToRisk:riskPerAccount>0?rewardPerAccount/riskPerAccount:null
  };
}

function parseTargetRows(rawTargets){
  if(!rawTargets||typeof rawTargets!=='object')return {error:'Add at least one target.'};
  const indices=Object.keys(rawTargets).filter(key=>/^\d+$/.test(key)).sort((a,b)=>Number(a)-Number(b));
  if(!indices.length||indices.length>MAX_TARGETS)return {error:`A preset needs between 1 and ${MAX_TARGETS} targets.`};
  const targets=[];
  for(const index of indices){
    const row=rawTargets[index];
    if(!row||typeof row!=='object')return {error:'Invalid target data.'};
    const contracts=Number(row.contracts),
      takeProfitPoints=Number(row.takeProfitPoints),
      stopLossPoints=Number(row.stopLossPoints),
      stopManagement=row.stopManagement;
    if(!Number.isInteger(contracts)||contracts<1||contracts>10000)return {error:'Each target needs a whole number of contracts between 1 and 10,000.'};
    if(!Number.isFinite(takeProfitPoints)||takeProfitPoints<0||takeProfitPoints>100000)return {error:'Each target needs a take-profit distance of 0 or more points (0 means a running/trailing target).'};
    if(!Number.isFinite(stopLossPoints)||stopLossPoints<=0||stopLossPoints>100000)return {error:'Each target needs a stop-loss distance greater than 0 points.'};
    if(!STOP_MANAGEMENT.includes(stopManagement))return {error:'Choose a valid stop management option for each target.'};
    targets.push({contracts,takeProfitPoints,stopLossPoints,stopManagement});
  }
  return {targets};
}

function parsePreset(body){
  const name=typeof body.name==='string'?body.name.trim():'';
  if(!name||name.length>80)return {error:'Enter an ATM name of up to 80 characters.'};
  const {targets,error}=parseTargetRows(body.targets);
  if(error)return {error};
  return {value:{name,targets}};
}

function snapshotPreset(preset){
  return {name:preset.name,riskPerAccount:presetMetrics(preset).riskPerAccount};
}

function realizedR(pnl,accountCount,snapshot){
  if(!snapshot||!Number.isFinite(pnl)||!Number.isFinite(accountCount)||accountCount<=0||!Number.isFinite(snapshot.riskPerAccount)||snapshot.riskPerAccount<=0)return null;
  return pnl/(accountCount*snapshot.riskPerAccount);
}

module.exports={DEFAULT_PRESETS,STOP_MANAGEMENT,STOP_MANAGEMENT_LABELS,MAX_TARGETS,presetMetrics,parsePreset,snapshotPreset,realizedR};
