const ACCOUNT_TYPES=['evaluation','funded','personal','demo'];

function accountIds(value){
  const ids=value===undefined?[]:Array.isArray(value)?value:[value];
  if(ids.length<1||ids.length>100||ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{24}$/i.test(id)))return null;
  const normalized=ids.map(id=>id.toLowerCase());
  return new Set(normalized).size===normalized.length?normalized:null;
}

function resolveAccountSelection(user,body,previous=[]){
  if(!user)return {error:'Your user account is unavailable. Sign in again.'};
  if(body.accountsMode==='legacy')return {accounts:[]};
  if(body.accountsMode!=='managed')return {error:'Choose managed accounts or a legacy account record.'};
  const ids=accountIds(body.accountIds);
  if(!ids)return {error:'Select between 1 and 100 distinct trading accounts.'};
  const profiles=new Map((user.tradingAccounts||[]).map(account=>[String(account._id),account]));
  const retained=new Set(previous.map(account=>String(account.accountId)));
  const accounts=[];
  for(const id of ids){
    const account=profiles.get(id);
    if(!account||(account.archived&&!retained.has(id)))return {error:'Choose your active trading accounts. Archived accounts can only be retained on existing trades.'};
    if(account.currency!==body.currency.trim().toUpperCase())return {error:'Selected trading accounts must use the trade currency. Record different currencies separately.'};
    const saved=previous.find(item=>String(item.accountId)===id);
    accounts.push({accountId:account._id,name:saved?saved.name:account.name});
  }
  return {accounts,accountCount:accounts.length};
}

function tradeAccountLabel(trade,user){
  if(!trade.accounts||!trade.accounts.length)return trade.account||'';
  const profiles=new Map((user.tradingAccounts||[]).map(account=>[String(account._id),account.name]));
  return trade.accounts.map(account=>profiles.get(String(account.accountId))||account.name).join(', ');
}

module.exports={ACCOUNT_TYPES,accountIds,resolveAccountSelection,tradeAccountLabel};