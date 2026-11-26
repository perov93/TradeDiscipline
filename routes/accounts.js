const express=require('express');
const {ACCOUNT_TYPES,accountIds}=require('../lib/account-selection');
const {parseTracking}=require('../lib/account-tracking');
const {accountLifecycleFor,parseLifecycleEvent}=require('../lib/account-lifecycle');

module.exports=function accountRoutes({User,auth,validId}){
  const router=express.Router();
  router.use(auth);
  const fail=(req,res,message)=>{
    req.session.error=message;
    return res.redirect('/#settings');
  };
  router.post('/account',async(req,res,next)=>{
    try{
      const user=await User.findById(req.session.user.id);
      if(!user)return res.sendStatus(401);
      const {id,name,type,currency,status}=req.body;
      if(typeof name!=='string'||!name.trim()||name.trim().length>80||
        !ACCOUNT_TYPES.includes(type)||typeof currency!=='string'||!/^[A-Za-z]{3}$/.test(currency)||
        !['active','archived'].includes(status))return fail(req,res,'Enter an account name, type, three-letter currency, and valid status.');
      const account=id&&validId(id)?user.tradingAccounts.id(id):null;
      if(id&&!account)return res.sendStatus(404);
      if(!account&&user.tradingAccounts.length>=100)return fail(req,res,'You can save up to 100 trading accounts.');
      const values={name:name.trim(),type,currency:currency.toUpperCase(),archived:status==='archived'};
      if(account&&account.lifecycleEvents.length){
        const lifecycle=accountLifecycleFor(account);
        if(type!==account.type)return fail(req,res,'Use confirmed lifecycle events to record funding. Create a new profile for a new attempt or a different account type.');
        if(lifecycle.terminal&&!values.archived)return fail(req,res,'Blown and closed accounts must remain archived. Create a new profile for a new attempt.');
      }
      const tracking=parseTracking(req.body,account&&account.tracking);
      if(tracking.error)return fail(req,res,tracking.error);
      if(account&&accountLifecycleFor(account).terminal&&tracking.value&&tracking.value.enabled)return fail(req,res,'Tracking cannot be restarted for a blown or closed attempt. Create a new profile.');
      const funding=account&&account.lifecycleEvents.find(event=>event.kind==='funded');
      if(funding&&tracking.value&&tracking.value.enabled&&tracking.value.startDate<funding.date)return fail(req,res,'Funded tracking cannot start before the confirmed funding date.');
      if(tracking.value!==undefined)values.tracking=tracking.value;
      if(account&&account.currency!==values.currency)return fail(req,res,'Account currency cannot be changed. Archive this account and create a new one for another currency.');
      if(user.tradingAccounts.some(item=>String(item._id)!==String(id||'')&&item.name.toLowerCase()===values.name.toLowerCase()))return fail(req,res,'Choose a unique trading account name.');
      if(account)Object.assign(account,values);
      else user.tradingAccounts.push(values);
      user.increment();
      await user.save();
      req.session.success='Trading account saved. Existing trade results and discipline state are unchanged.';
      res.redirect('/#settings');
    }catch(error){
      if(error.name==='VersionError')return fail(req,res,'This account changed while you were saving. Refresh and try again.');
      next(error);
    }
  });
  router.post('/account/:id/event',async(req,res,next)=>{
    try{
      const user=await User.findById(req.session.user.id);
      if(!user)return res.sendStatus(401);
      const account=validId(req.params.id)&&user.tradingAccounts.id(req.params.id);
      if(!account)return res.sendStatus(404);
      const count=String(account.lifecycleEvents.length);
      if(req.body.eventCount!==count)return fail(req,res,'This account history changed. Refresh before recording another event.');
      const parsed=parseLifecycleEvent(account,req.body);
      if(parsed.error)return fail(req,res,parsed.error);
      account.lifecycleEvents.push(parsed.value);
      if(parsed.value.kind==='funded')account.type='funded';
      if(['blown','closed'].includes(parsed.value.kind))account.archived=true;
      if(['funded','blown','closed'].includes(parsed.value.kind)&&account.tracking)account.tracking.enabled=false;
      user.increment();
      await user.save();
      req.session.success='Confirmed account event recorded. History is permanent; journal results and discipline state are unchanged.';
      res.redirect('/#settings');
    }catch(error){
      if(error.name==='VersionError')return fail(req,res,'This account changed while you were saving. Refresh and review its history.');
      next(error);
    }
  });
  router.post('/selection',async(req,res,next)=>{
    try{
      const user=await User.findById(req.session.user.id);
      if(!user)return res.sendStatus(401);
      const {id,name}=req.body;
      const ids=accountIds(req.body.accountIds);
      if(typeof name!=='string'||!name.trim()||name.trim().length>80||!ids)return fail(req,res,'Name the selection and choose between 1 and 100 distinct active accounts.');
      const accounts=ids.map(id=>user.tradingAccounts.id(id));
      if(accounts.some(account=>!account||account.archived))return fail(req,res,'Saved selections must contain only your active accounts.');
      if(new Set(accounts.map(account=>account.currency)).size!==1)return fail(req,res,'A saved selection must use one currency.');
      const selection=id&&validId(id)?user.accountSelections.id(id):null;
      if(id&&!selection)return res.sendStatus(404);
      if(!selection&&user.accountSelections.length>=100)return fail(req,res,'You can save up to 100 account selections.');
      if(user.accountSelections.some(item=>String(item._id)!==String(id||'')&&item.name.toLowerCase()===name.trim().toLowerCase()))return fail(req,res,'Choose a unique saved selection name.');
      const values={name:name.trim(),accountIds:ids};
      if(selection)Object.assign(selection,values);
      else user.accountSelections.push(values);
      await user.save();
      req.session.success='Account selection saved. Existing trades keep their original account membership.';
      res.redirect('/#settings');
    }catch(error){next(error)}
  });
  router.post('/selection/:id/delete',async(req,res,next)=>{
    try{
      const user=await User.findById(req.session.user.id);
      if(!user)return res.sendStatus(401);
      const selection=validId(req.params.id)&&user.accountSelections.id(req.params.id);
      if(!selection)return res.sendStatus(404);
      selection.deleteOne();
      await user.save();
      req.session.success='Saved selection deleted. Existing trades are unchanged.';
      res.redirect('/#settings');
    }catch(error){next(error)}
  });
  return router;
};