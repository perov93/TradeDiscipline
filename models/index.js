const mongoose=require('mongoose');
const {Schema,model}=mongoose;
const {DEFAULT_PRESETS,STOP_MANAGEMENT}=require('../lib/atm');
const {MODES,PLATFORMS,validDate,validMoney}=require('../lib/account-tracking');
const {LIFECYCLE_LABELS}=require('../lib/account-lifecycle');
const trackingSchema=new Schema({
  enabled:{type:Boolean,required:true,default:true},
  phase:{type:String,enum:['evaluation','funded'],required:true},
  mode:{type:String,enum:MODES,required:true},
  platform:{type:String,enum:PLATFORMS,required:true},
  startDate:{type:String,required:true,validate:{validator:validDate,message:'Choose a valid tracking start date.'}},
  startingBalance:{type:Number,required:true,validate:{validator:validMoney,message:'Enter a valid starting balance.'}},
  profitTarget:{type:Number,required:true,validate:{validator:validMoney,message:'Enter a valid profit target.'}},
  drawdown:{type:Number,required:true,validate:{validator:function(value){return validMoney(value)&&value<this.startingBalance},message:'Drawdown must be positive and smaller than the starting balance.'}}
},{_id:false});
const userSchema=new Schema({email:{type:String,required:true,unique:true,lowercase:true,trim:true},passwordHash:{type:String,required:true},name:{type:String,required:true,trim:true,maxlength:80},limits:{maxTrades:{type:Number,default:3,min:1,max:100},maxLosses:{type:Number,default:2,min:1,max:100},cooldownMinutes:{type:Number,default:15,min:1,max:240}},timezone:{type:String,default:'Europe/Sofia'}},{timestamps:true});
const limitsSchema=new Schema({
  maxTrades:{type:Number,required:true,min:1,max:100},
  maxLosses:{type:Number,required:true,min:1,max:100},
  cooldownMinutes:{type:Number,required:true,min:1,max:240}
},{_id:false});
const {DEFAULT_PREFERENCES,TABS,ANALYSIS_RANGES}=require('../lib/settings');
const preferencesSchema=new Schema({
  defaultCurrency:{type:String,default:DEFAULT_PREFERENCES.defaultCurrency,match:/^[A-Z]{3}$/},
  calendarCurrency:{type:String,default:DEFAULT_PREFERENCES.calendarCurrency,match:/^[A-Z]{3}$/},
  analysisRange:{type:String,default:DEFAULT_PREFERENCES.analysisRange,enum:ANALYSIS_RANGES},
  defaultTab:{type:String,default:DEFAULT_PREFERENCES.defaultTab,enum:TABS},
  showWorldClocks:{type:Boolean,default:true},
  showForexHours:{type:Boolean,default:true},
  showNyReminder:{type:Boolean,default:true},
  showEconomicCalendar:{type:Boolean,default:true},
  showMotivationalMessage:{type:Boolean,default:true},
  motivationalMessage:{type:String,default:DEFAULT_PREFERENCES.motivationalMessage,trim:true,maxlength:500}
},{_id:false});
userSchema.add({
  tradingAccounts:{type:[new Schema({
    name:{type:String,required:true,trim:true,maxlength:80},
    type:{type:String,enum:['evaluation','funded','personal','demo'],required:true},
    currency:{type:String,required:true,match:/^[A-Z]{3}$/},
    archived:{type:Boolean,default:false},
    tracking:{type:trackingSchema,default:null},
    lifecycleEvents:{type:[new Schema({
      kind:{type:String,enum:Object.keys(LIFECYCLE_LABELS),required:true},
      date:{type:String,required:true,validate:{validator:validDate,message:'Choose a valid event date.'}},
      recordedAt:{type:Date,required:true,default:Date.now},
      notes:{type:String,default:'',trim:true,maxlength:500},
      amount:{type:Number,default:null,validate:{validator:function(value){return this.kind==='payout'?validMoney(value):value===null},message:'Only payouts require a positive monetary amount.'}},
      trackingSnapshot:{type:trackingSchema,default:null}
    })],default:[]}
  })],default:[]},
  accountSelections:{type:[new Schema({
    name:{type:String,required:true,trim:true,maxlength:80},
    accountIds:{type:[Schema.Types.ObjectId],default:[]}
  })],default:[]},
  atmSettings:{type:new Schema({
    presets:{type:[new Schema({
      name:{type:String,required:true,trim:true,maxlength:80},
      targets:{type:[new Schema({
        contracts:{type:Number,required:true,min:1,validate:{validator:Number.isInteger,message:'Contracts must be a whole number.'}},
        takeProfitPoints:{type:Number,required:true,min:0},
        stopLossPoints:{type:Number,required:true,min:0.01},
        stopManagement:{type:String,enum:STOP_MANAGEMENT,default:'stop',required:true}
      },{_id:false})],validate:{validator:value=>Array.isArray(value)&&value.length>=1&&value.length<=20,message:'A preset needs between 1 and 20 targets.'}}
    })],default:()=>DEFAULT_PRESETS.map((preset,index)=>({...preset,_id:`00000000000000000000000${index+1}`}))}
  },{_id:false}),default:()=>({})},
  preferences:{type:preferencesSchema,default:()=>({})},
  pendingSettings:{type:new Schema({
    timezone:{type:String,required:true},
    limits:{type:limitsSchema,required:true},
    effectiveAt:{type:Date,required:true}
  },{_id:false}),default:null}
});
const ruleSchema=new Schema({user:{type:Schema.Types.ObjectId,ref:'User',required:true,index:true},title:{type:String,required:true,maxlength:140},description:{type:String,default:'',maxlength:500},active:{type:Boolean,default:true},order:{type:Number,default:0}},{timestamps:true});
const tradeSchema=new Schema({user:{type:Schema.Types.ObjectId,ref:'User',required:true,index:true},account:{type:String,default:'',maxlength:80},accountCount:{type:Number,default:1,min:1,max:100,validate:{validator:Number.isInteger,message:'Account count must be a whole number.'}},session:{type:String,default:'',maxlength:80},checklistCompleted:{type:Boolean,default:null},planDeviationReason:{type:String,default:'',maxlength:500},instrument:{type:String,default:'',maxlength:40},side:{type:String,enum:['BUY','SELL',''],default:''},strategy:{type:String,default:'',maxlength:120},outcome:{type:String,enum:['WIN','LOSS','BREAKEVEN'],required:true},pnl:{type:Number,default:0},currency:{type:String,default:'USD',uppercase:true,match:/^[A-Z]{3}$/},tradeTime:{type:String,default:null,match:/^(?:[01]\d|2[0-3]):[0-5]\d$/},images:{type:[new Schema({id:{type:String,required:true},mime:{type:String,enum:['image/jpeg','image/png','image/webp'],required:true}},{_id:false})],default:[]},videos:{type:[new Schema({id:{type:String,required:true},mime:{type:String,enum:['video/mp4','video/webm'],required:true}},{_id:false})],default:[]},imageId:{type:String,default:''},imageMime:{type:String,enum:['','image/jpeg','image/png','image/webp'],default:''},tradingViewId:{type:String,default:'',validate:{validator:value=>!value||/^[a-z0-9]{8}$/i.test(value),message:'TradingView snapshot ID is invalid.'}},notes:{type:String,default:'',maxlength:3000},emotion:{type:String,enum:['calm','fomo','revenge','other'],default:'calm'},followedPlan:{type:Boolean,default:true},createdAt:{type:Date,default:Date.now,index:true}},{timestamps:true});
const setupExampleSchema=tradeSchema.clone();
setupExampleSchema.remove('accountCount');
setupExampleSchema.add({
  title:{type:String,required:true,trim:true,maxlength:140},
  accountCount:{type:Number,default:null,min:1,max:100,validate:{validator:value=>value==null||Number.isInteger(value),message:'Account count must be a whole number.'}}
});
tradeSchema.add({isAPlus:{type:Boolean,default:false}});
tradeSchema.add({accounts:{type:[new Schema({
  accountId:{type:Schema.Types.ObjectId,required:true},
  name:{type:String,required:true,maxlength:80}
},{_id:false})],default:[]}});
tradeSchema.add({atm:{type:new Schema({name:{type:String,required:true},riskPerAccount:{type:Number,required:true,min:0.01}},{_id:false}),default:null}});
tradeSchema.add({occurredAt:{type:Date,default:null}});
const stateSchema=new Schema({user:{type:Schema.Types.ObjectId,ref:'User',unique:true,required:true},dayKey:{type:String,default:''},stopped:{type:Boolean,default:false},cooldownUntil:{type:Date,default:null},checks:{type:[String],default:[]},checkTime:{type:Date,default:null}},{timestamps:true});
const eventSchema=new Schema({user:{type:Schema.Types.ObjectId,ref:'User',required:true,index:true},type:{type:String,required:true},detail:{type:String,default:''},at:{type:Date,default:Date.now}},{timestamps:true});
const noSetupSchema=new Schema({user:{type:Schema.Types.ObjectId,ref:'User',required:true,index:true},date:{type:String,required:true,match:/^\d{4}-\d{2}-\d{2}$/},notes:{type:String,default:'',maxlength:3000}},{timestamps:true});
noSetupSchema.index({user:1,date:-1});
module.exports={User:model('User',userSchema),Rule:model('Rule',ruleSchema),Trade:model('Trade',tradeSchema),SetupExample:model('SetupExample',setupExampleSchema),State:model('State',stateSchema),Event:model('Event',eventSchema),NoSetup:model('NoSetup',noSetupSchema)};
