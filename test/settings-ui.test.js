const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

function node(values={}){
  const handlers={},classes=new Set();
  return {
    hidden:false,textContent:'',dataset:{},attributes:{},
    classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name)},add:name=>classes.add(name),contains:name=>classes.has(name)},
    addEventListener(type,handler){(handlers[type]||=[]).push(handler)},
    emit(type,values={}){
      const event={target:this,defaultPrevented:false,preventDefault(){this.defaultPrevented=true},...values};
      (handlers[type]||[]).forEach(handler=>handler(event));
      return event;
    },
    setAttribute(name,value){this.attributes[name]=value},removeAttribute(name){delete this.attributes[name]},
    ...values
  };
}
function setup({tracker=false,trackerEnabled=false}={}){
  const main=node({values:{name:'Owner',maxTrades:'3'},reset(){this.values={name:'Owner',maxTrades:'3'}}});
  const currencies=['USD','USD','EUR'];
  const inputs=currencies.map((currency,index)=>node({
    name:'accountIds',value:String(index),checked:false,disabled:false,
    setCustomValidity(message){this.validationMessage=message}
  }));
  const cards=inputs.map((input,index)=>node({dataset:{currency:currencies[index]},querySelector:()=>input}));
  const hint=node(),count=node(),submit=node(),savebar=node(),saveText=node({textContent:'Save settings'}),discard=node({hidden:true});
  const toggle=node({checked:trackerEnabled,disabled:false,dataset:{trackingReady:'true'}}),controls=node({disabled:!trackerEnabled}),availability=node();
  const type=node({value:'evaluation'}),currency=node({value:'USD'});
  const form=node({
    elements:{type,currency},
    querySelectorAll:()=>cards,
    querySelector:selector=>({'[data-st-pick-hint]':hint,'[data-st-pick-count]':count,'button[type="submit"]:not([form])':submit,
      '[data-tracking-controls]':controls,'[data-tracking-availability]':availability})[selector],
    reset(){inputs.forEach(input=>{input.checked=false});toggle.checked=trackerEnabled;type.value='evaluation';currency.value='USD'},
    reportValidity(){this.validityReported=true}
  });
  toggle.closest=()=>form;
  const summary=node({focus(){this.focused=true}}),details={open:true,querySelector:()=>summary};
  const cancel=node({closest:selector=>selector==='form'?form:details});
  const target=node({top:800,getBoundingClientRect(){return {top:this.top}},scrollIntoView(options){this.scrollOptions=options}});
  const profile=node({top:100,getBoundingClientRect(){return {top:this.top}}});
  const data=node({top:1600,getBoundingClientRect(){return {top:this.top}}});
  const nav=node({scrollWidth:200,clientWidth:200,scrollLeft:0,getBoundingClientRect:()=>({left:0,right:100})});
  const journalTarget=node({scrollIntoView(options){this.scrollOptions=options},focus(options){this.focusOptions=options}});
  const journalRow={open:false,querySelector:()=>journalTarget};
  const journalShortcut=node({closest:()=>journalRow});
  const jump=node({dataset:{stJump:'st-accounts'},getBoundingClientRect:()=>({left:130-nav.scrollLeft,right:200-nav.scrollLeft})});
  const profileJump=node({dataset:{stJump:'st-profile'},getBoundingClientRect:()=>({left:-nav.scrollLeft,right:100-nav.scrollLeft})});
  const dataJump=node({dataset:{stJump:'st-data'},getBoundingClientRect:()=>({left:230-nav.scrollLeft,right:300-nav.scrollLeft})});
  const navButtons=[profileJump,jump,dataJump];
  const panel=node({
    querySelectorAll:selector=>({
      '[data-st-jump]':navButtons,'[data-st-selection]':[form],'.st-editor':[form],'[data-st-cancel]':[cancel],
      '[data-tracking-enabled]':tracker?[toggle]:[],'[data-account-tracker-open]':[journalShortcut]
    })[selector]||[],
    querySelector:selector=>({
      '[data-st-form]':main,'[data-st-savebar]':savebar,'[data-st-savebar-text]':saveText,'[data-st-discard]':discard,'.st-nav':nav
    })[selector]
  });
  const window=node();
  const frames=[],observers={},scroller={scrollTop:0,clientHeight:800,scrollHeight:3000},layout={scrollMargin:'74px',scrollPadding:'0px'};
  class FormData{
    constructor(record){this.record=record}
    entries(){
      return this.record===main?Object.entries(main.values):[
        ...inputs.filter(input=>input.checked&&!input.disabled).map(input=>[input.name,input.value]),
        ...(tracker?[['type',type.value],['currency',currency.value],...(toggle.checked&&!toggle.disabled?[['trackingEnabled','on']]:[])]:[])
      ];
    }
  }
  const context={
    document:{getElementById:id=>({'settings':panel,'st-profile':profile,'st-accounts':target,'st-data':data})[id],scrollingElement:scroller},
    window,FormData,matchMedia:()=>({matches:true}),getComputedStyle:element=>element===scroller?{scrollPaddingTop:layout.scrollPadding}:{scrollMarginTop:layout.scrollMargin},
    requestAnimationFrame:callback=>{frames.push(callback);return frames.length},
    ResizeObserver:class{constructor(callback){observers.resize=callback}observe(){}},
    MutationObserver:class{constructor(callback){observers.visibility=callback}observe(){}}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','public','settings-ui.js'),'utf8'),context);
  return {main,inputs,cards,hint,count,submit,savebar,saveText,discard,form,cancel,details,summary,panel,window,jump,target,toggle,controls,availability,type,currency,journalTarget,journalRow,journalShortcut,
    profile,data,nav,navButtons,profileJump,dataJump,scroller,layout,observers,frames,flushFrame(){frames.splice(0).forEach(callback=>callback())}};
}

test('settings section highlight follows scrolling in both directions and selects a short final section at the bottom',()=>{
  const ui=setup();
  ui.flushFrame();
  assert.equal(ui.profileJump.attributes['aria-current'],'location');
  assert.equal(ui.profile.classList.contains('is-active'),true);
  ui.profile.top=-800;
  ui.target.top=74;
  ui.window.emit('scroll');
  ui.window.emit('scroll');
  assert.equal(ui.frames.length,1,'Coalesce scroll events into one animation frame.');
  ui.flushFrame();
  assert.equal(ui.jump.attributes['aria-current'],'location');
  assert.equal(ui.profileJump.attributes['aria-current'],undefined);
  assert.equal(ui.target.classList.contains('is-active'),true);
  assert.equal(ui.profile.classList.contains('is-active'),false);
  assert.equal(ui.target.scrollOptions,undefined,'Following scrolling must not scroll the page again.');
  ui.data.top=600;
  ui.scroller.scrollTop=2200;
  ui.window.emit('scroll');
  ui.flushFrame();
  assert.equal(ui.dataJump.attributes['aria-current'],'location');
  assert.equal(ui.data.classList.contains('is-active'),true);
  assert.equal(ui.target.classList.contains('is-active'),false);
  ui.scroller.scrollTop=0;
  ui.profile.top=50;
  ui.target.top=800;
  ui.data.top=1600;
  ui.window.emit('scroll');
  ui.flushFrame();
  assert.equal(ui.profileJump.attributes['aria-current'],'location');
  assert.equal(ui.navButtons.filter(button=>button.classList.contains('is-on')).length,1);
  assert.equal([ui.profile,ui.target,ui.data].filter(section=>section.classList.contains('is-active')).length,1);
});

test('section tracking respects tab visibility, responsive offsets and layout changes without stealing focus',()=>{
  const ui=setup();
  ui.flushFrame();
  ui.panel.hidden=true;
  ui.profile.top=-800;
  ui.target.top=100;
  ui.window.emit('scroll');
  ui.flushFrame();
  assert.equal(ui.profileJump.attributes['aria-current'],'location');
  ui.layout.scrollMargin='120px';
  ui.nav.clientWidth=100;
  ui.nav.scrollWidth=300;
  ui.panel.hidden=false;
  ui.observers.visibility();
  ui.flushFrame();
  assert.equal(ui.jump.attributes['aria-current'],'location');
  assert.equal(ui.nav.scrollLeft,100,'Bring the active mobile pill into view horizontally only.');
  ui.nav.clientWidth=300;
  ui.window.emit('resize');
  ui.flushFrame();
  ui.nav.scrollLeft=0;
  ui.nav.clientWidth=100;
  ui.window.emit('resize');
  ui.flushFrame();
  assert.equal(ui.nav.scrollLeft,100,'Keep the same active pill visible after switching to a narrow viewport.');
  ui.target.top=300;
  ui.observers.resize();
  ui.flushFrame();
  assert.equal(ui.profileJump.attributes['aria-current'],'location');
  ui.target.top=80;
  ui.panel.emit('toggle');
  ui.flushFrame();
  assert.equal(ui.jump.attributes['aria-current'],'location');
  ui.layout.scrollMargin='74px';
  ui.window.emit('resize');
  ui.flushFrame();
  assert.equal(ui.profileJump.attributes['aria-current'],'location');
  assert.equal(ui.target.scrollOptions,undefined);
  ui.layout.scrollMargin='120px';
  ui.layout.scrollPadding='70px';
  ui.target.top=190;
  ui.jump.emit('click');
  ui.window.emit('scroll');
  ui.flushFrame();
  assert.equal(ui.jump.attributes['aria-current'],'location','Match scrollIntoView alignment including the document scroll padding.');
  ui.target.top=192;
  ui.window.emit('scroll');
  ui.flushFrame();
  assert.equal(ui.profileJump.attributes['aria-current'],'location');
});

test('Journal Tracker shortcut expands and focuses journal progress without toggling or submitting the row',()=>{
  const ui=setup();
  let stopped=false;
  const event=ui.journalShortcut.emit('click',{stopPropagation(){stopped=true}});
  assert.equal(event.defaultPrevented,true);
  assert.equal(stopped,true);
  assert.equal(ui.journalRow.open,true);
  assert.equal(ui.journalTarget.scrollOptions.block,'start');
  assert.equal(ui.journalTarget.scrollOptions.behavior,'auto');
  assert.equal(ui.journalTarget.focusOptions.preventScroll,true);
});

test('selection picker prevents empty/mixed currency groups and Cancel restores the original selection',()=>{
  const ui=setup();
  assert.match(ui.inputs[0].validationMessage,/at least one account/);
  ui.inputs[0].checked=true;
  ui.form.emit('change');
  assert.equal(ui.count.textContent,'1 SELECTED');
  assert.equal(ui.inputs[2].disabled,true);
  assert.equal(ui.cards[2].classList.contains('is-blocked'),true);
  assert.equal(ui.inputs[0].validationMessage,'');
  assert.equal(ui.window.emit('beforeunload').defaultPrevented,true);
  ui.inputs[1].checked=true;
  ui.form.emit('change');
  assert.equal(ui.count.textContent,'2 SELECTED');
  ui.inputs[2].checked=true;
  ui.form.emit('change');
  assert.match(ui.hint.textContent,/one currency/);
  assert.equal(ui.panel.emit('submit',{target:ui.form}).defaultPrevented,true);
  assert.equal(ui.form.validityReported,true);
  ui.cancel.emit('click');
  assert.equal(ui.details.open,false);
  assert.equal(ui.summary.focused,true);
  assert.equal(ui.count.textContent,'0 SELECTED');
  assert.ok(ui.inputs.every(input=>!input.checked&&!input.disabled));
  assert.equal(ui.window.emit('beforeunload').defaultPrevented,false);
});

test('main settings dirty/discard state reflects actual form changes and section navigation remains usable',()=>{
  const ui=setup();
  ui.main.values.maxTrades='5';
  ui.main.emit('input');
  assert.equal(ui.savebar.classList.contains('is-dirty'),true);
  assert.equal(ui.discard.hidden,false);
  assert.match(ui.saveText.textContent,/unsaved/);
  assert.equal(ui.window.emit('beforeunload').defaultPrevented,true);
  ui.discard.emit('click');
  assert.equal(ui.main.values.maxTrades,'3');
  assert.equal(ui.discard.hidden,true);
  assert.equal(ui.savebar.classList.contains('is-dirty'),false);
  assert.equal(ui.window.emit('beforeunload').defaultPrevented,false);
  ui.jump.emit('click');
  assert.equal(ui.jump.attributes['aria-current'],'location');
  assert.equal(ui.target.classList.contains('is-active'),true);
  assert.equal(ui.target.scrollOptions.behavior,'auto');
  ui.main.values.name='Changed';
  ui.panel.emit('submit',{target:ui.main});
  assert.equal(ui.window.emit('beforeunload').defaultPrevented,false);
});

test('tracker toggle enables required controls only for supported profiles and Cancel restores saved state',()=>{
  const ui=setup({tracker:true,trackerEnabled:true});
  assert.equal(ui.controls.disabled,false);
  ui.toggle.checked=false;
  ui.form.emit('change');
  assert.equal(ui.controls.disabled,true);
  assert.equal(ui.window.emit('beforeunload').defaultPrevented,true);
  ui.cancel.emit('click');
  assert.equal(ui.toggle.checked,true);
  assert.equal(ui.controls.disabled,false);
  assert.equal(ui.window.emit('beforeunload').defaultPrevented,false);
  ui.type.value='personal';
  ui.form.emit('change');
  assert.equal(ui.toggle.disabled,true);
  assert.equal(ui.controls.disabled,true);
  assert.match(ui.availability.textContent,/turn tracking off/);
  ui.cancel.emit('click');
  assert.equal(ui.type.value,'evaluation');
  assert.equal(ui.toggle.disabled,false);
  assert.equal(ui.controls.disabled,false);
  ui.currency.value='EUR';
  ui.currency.emit('input');
  assert.equal(ui.controls.disabled,true);
  ui.cancel.emit('click');
  assert.equal(ui.currency.value,'USD');
  assert.equal(ui.controls.disabled,false);
  ui.toggle.dataset.trackingReady='false';
  ui.form.emit('change');
  assert.equal(ui.toggle.disabled,true);
  assert.equal(ui.controls.disabled,true);
  assert.match(ui.availability.textContent,/Restart the app server/);
});
