const express=require('express');
const {parsePreset}=require('../lib/atm');

module.exports=function({User,auth,validId}){
  const router=express.Router();
  router.use(auth);
  router.post('/preset',async(req,res,next)=>{
    try{
      const {value,error}=parsePreset(req.body);
      if(error){req.session.error=error;return res.redirect('/#settings')}
      const user=await User.findById(req.session.user.id);
      if(!user)return res.sendStatus(401);
      if(req.body.id){
        if(!validId(req.body.id))return res.sendStatus(404);
        const preset=user.atmSettings.presets.id(req.body.id);
        if(!preset)return res.sendStatus(404);
        preset.set(value);
      }else{
        if(user.atmSettings.presets.length>=50){req.session.error='You can save up to 50 ATM presets.';return res.redirect('/#settings')}
        user.atmSettings.presets.push(value);
      }
      await user.save();
      req.session.success='ATM preset saved. Existing trade risk snapshots remain unchanged.';
      res.redirect('/#settings');
    }catch(error){next(error)}
  });
  router.post('/preset/:id/delete',async(req,res,next)=>{
    try{
      if(!validId(req.params.id))return res.sendStatus(404);
      const user=await User.findById(req.session.user.id);
      if(!user)return res.sendStatus(401);
      const preset=user.atmSettings.presets.id(req.params.id);
      if(!preset)return res.sendStatus(404);
      preset.deleteOne();
      await user.save();
      req.session.success='ATM preset deleted. Existing trade risk snapshots remain unchanged.';
      res.redirect('/#settings');
    }catch(error){next(error)}
  });
  return router;
};
