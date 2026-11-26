const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

test('image preview zooms, resets, handles errors and opens another image at fit size',()=>{
  const listeners=()=>({
    handlers:{},
    addEventListener(event,callback){this.handlers[event]=callback},
    emit(event,data){this.handlers[event](data)}
  });
  const dialog={...listeners(),open:false,showModal(){this.open=true}};
  const image={...listeners(),hidden:true,naturalWidth:1600,naturalHeight:800,style:{},
    get clientWidth(){return parseFloat(this.style.width)||0},
    get clientHeight(){return this.clientWidth/2},
    complete:false
  };
  const classes=new Set();
  const viewport={...listeners(),hidden:true,clientWidth:800,clientHeight:500,scrollLeft:0,scrollTop:0,
    setPointerCapture(id){this.captured=id},
    classList:{
      add:name=>classes.add(name),
      remove:name=>classes.delete(name),
      toggle(name,value){if(value)classes.add(name);else classes.delete(name)}
    }
  };
  const zoomIn={...listeners()},zoomOut={...listeners()},reset={...listeners(),textContent:''};
  const status={hidden:false,textContent:''};
  const tradingViewLink={hidden:true,removeAttribute(name){delete this[name]}};
  const elements={
    imagePreviewDialog:dialog,imagePreviewFull:image,imagePreviewStatus:status,
    imagePreviewViewport:viewport,imageZoomIn:zoomIn,imageZoomOut:zoomOut,imageZoomReset:reset,
    imagePreviewTradingView:tradingViewLink
  };
  const source=fs.readFileSync(path.join(__dirname,'..','public','image-preview.js'),'utf8');
  const context={document:{getElementById:id=>elements[id],querySelectorAll:()=>[]},window:listeners(),Event:class{}};
  vm.runInNewContext(source,context);
  const button={...listeners(),dataset:{imageSrc:'/trades/1/image'}};
  context.testButton=button;
  vm.runInNewContext('bindImagePreview(testButton)',context);
  button.emit('click');
  assert.equal(dialog.open,true);
  assert.equal(zoomIn.disabled,true);
  image.emit('load');
  assert.equal(viewport.hidden,false);
  assert.equal(image.style.width,'800px');
  assert.equal(reset.textContent,'100%');
  zoomIn.emit('click');
  assert.equal(image.style.width,'1000px');
  assert.equal(reset.textContent,'125%');
  assert.equal(zoomOut.disabled,false);
  assert.equal(viewport.scrollLeft,100);
  assert.equal(classes.has('is-zoomed'),true);
  viewport.emit('pointerdown',{isPrimary:true,button:0,pointerId:1,clientX:200,clientY:100});
  assert.equal(viewport.captured,1);
  assert.equal(classes.has('is-dragging'),true);
  const initialTop=viewport.scrollTop;
  viewport.emit('pointermove',{pointerId:1,clientX:150,clientY:80});
  assert.equal(viewport.scrollLeft,150);
  assert.equal(viewport.scrollTop,initialTop+20);
  viewport.emit('pointerup',{pointerId:1});
  assert.equal(classes.has('is-dragging'),false);
  viewport.emit('pointermove',{pointerId:1,clientX:100,clientY:50});
  assert.equal(viewport.scrollLeft,150);
  for(let i=0;i<20;i++)zoomIn.emit('click');
  assert.equal(reset.textContent,'400%');
  assert.equal(zoomIn.disabled,true);
  reset.emit('click');
  assert.equal(image.style.width,'800px');
  assert.equal(zoomOut.disabled,true);
  assert.equal(reset.disabled,true);
  assert.equal(classes.has('is-zoomed'),false);
  zoomIn.emit('click');
  image.emit('error');
  assert.equal(viewport.hidden,true);
  assert.equal(zoomIn.disabled,true);
  assert.match(status.textContent,/Could not load/);
  button.dataset.imageSrc='/trades/2/image';
  button.emit('click');
  image.emit('load');
  assert.equal(image.src,'/trades/2/image');
  assert.equal(reset.textContent,'100%');
  assert.equal(image.style.width,'800px');
  const snapshot={...listeners(),dataset:{
    imageSrc:'https://s3.tradingview.com/snapshots/z/ZWvJ4X1B.png',tradingViewId:'ZWvJ4X1B'
  }};
  context.testSnapshot=snapshot;
  vm.runInNewContext('bindImagePreview(testSnapshot)',context);
  snapshot.emit('click');
  assert.equal(tradingViewLink.hidden,false);
  assert.equal(tradingViewLink.href,'https://www.tradingview.com/x/ZWvJ4X1B/');
  image.emit('error');
  assert.equal(tradingViewLink.hidden,false);
  snapshot.dataset.tradingViewId='AbCd1234';
  snapshot.emit('click');
  assert.equal(tradingViewLink.href,'https://www.tradingview.com/x/AbCd1234/');
  button.emit('click');
  assert.equal(tradingViewLink.hidden,true);
  assert.equal(tradingViewLink.href,undefined);
  snapshot.dataset.tradingViewId='javascript:alert(1)';
  snapshot.emit('click');
  assert.equal(tradingViewLink.hidden,true);
  assert.equal(tradingViewLink.href,undefined);
});

function setupUploadForm(overrides={}){
  const element=()=>({
    handlers:{},children:[],dataset:{},hidden:false,value:'',files:[],
    addEventListener(event,callback){this.handlers[event]=callback},
    emit(event,data){return this.handlers[event](data)},
    append(...children){this.children.push(...children)},
    replaceChildren(){this.children=[]},
    setAttribute(){},
    removeAttribute(name){delete this[name]}
  });
  const input=element(),preview=element(),error=element(),submit=element(),form=element();
  const videoInput=element(),videoPreview=element();
  const uploadStatus=element(),progress=element(),message=element(),percent=element();
  uploadStatus.hidden=true;
  uploadStatus.querySelector=selector=>({
    progress,'[role="status"]':message,'[data-upload-percent]':percent
  })[selector];
  form.action='/trades';
  form.querySelector=selector=>({
    '[data-image-input]':input,
    '[data-upload-preview]':preview,
    '[data-video-input]':videoInput,
    '[data-video-upload-preview]':videoPreview,
    '[data-video-upload-status]':uploadStatus,
    '.upload-error':error,
    '[type="submit"]':submit,
    '[name="_csrf"]':{value:'csrf-token'}
  })[selector];
  form.querySelectorAll=()=>[];
  const source=fs.readFileSync(path.join(__dirname,'..','public','app.js'),'utf8');
  const block=source.slice(source.indexOf("document.querySelectorAll('[data-image-upload]')"),source.indexOf('const tradeFields={'));
  const videoSource=fs.readFileSync(path.join(__dirname,'..','public','video-preview.js'),'utf8');
  let nextUrl=0;
  const context={
    document:{
      querySelectorAll:()=>[form],
      createElement:element
    },
    URL:{
      createObjectURL:()=>`blob:image-${++nextUrl}`,
      revokeObjectURL(){}
    },
    bindImagePreview(){},
    ...overrides
  };
  vm.runInNewContext(videoSource.slice(0,videoSource.indexOf('(()=>{'))+block,context);
  return {form,input,preview,error,submit,videoInput,videoPreview,uploadStatus,progress,message,percent,element};
}

test('journal previews selected video size and duration and enforces media limits',()=>{
  const {input,preview,error,videoInput,videoPreview}=setupUploadForm();
  input.files=[{name:'first.png',size:100},{name:'second.png',size:200}];
  input.emit('change');
  assert.equal(preview.hidden,false);
  assert.equal(preview.children.length,2);
  assert.equal(preview.children[1].dataset.imageSrc,'blob:image-2');
  input.files=Array.from({length:11},(_,index)=>({name:`${index}.png`,size:100}));
  input.emit('change');
  assert.equal(preview.hidden,true);
  assert.equal(error.hidden,false);
  assert.match(error.textContent,/up to 10 images/);
  const clip={name:'recording.mp4',type:'video/mp4',size:1_000_000_000};
  videoInput.files=[clip,{name:'short.webm',type:'video/webm',size:24_500_000}];
  videoInput.emit('change');
  assert.equal(videoPreview.hidden,false);
  assert.deepEqual(videoPreview.children.map(item=>item.children[1].textContent),[
    'recording.mp4 · 1 GB',`short.webm · ${(24.5).toLocaleString()} MB`
  ]);
  const [video,,duration]=videoPreview.children[0].children;
  video.duration=83.7;
  video.emit('loadedmetadata');
  assert.equal(duration.textContent,'1:23');
  assert.equal(error.hidden,true);
  videoInput.files=[{...clip,size:1_000_000_001}];
  videoInput.emit('change');
  assert.equal(videoPreview.hidden,true);
  assert.equal(error.hidden,false);
  assert.equal(error.textContent,'Videos must be 1 GB or smaller.');
});

test('visible saved video thumbnails show size and duration and share metadata with the edit form',async()=>{
  const element=()=>({
    nodeType:1,isConnected:true,dataset:{},children:[],
    append(...children){this.children.push(...children)},
    querySelector(selector){return this.children.find(child=>`.${child.className}`===selector)},
    querySelectorAll(){return []},
    setAttribute(name,value){this[name]=value},
    removeAttribute(name){delete this[name]},
    addEventListener(){},
    load(){this.loaded=true}
  });
  const thumbnail=()=>Object.assign(element(),{
    dataset:{videoSrc:'/trades/1/videos/clip'},matches:()=>true
  });
  const gallery=thumbnail(),editor=thumbnail(),videos=[],requests=[],observed=new Set();
  let visibility,mutations;
  const source=fs.readFileSync(path.join(__dirname,'..','public','video-preview.js'),'utf8');
  vm.runInNewContext(source,{
    document:{
      body:element(),
      createElement(tag){
        const node=element();
        if(tag==='video')videos.push(node);
        return node;
      },
      querySelectorAll:()=>[gallery],
      addEventListener(){}
    },
    IntersectionObserver:class{
      constructor(callback){visibility=callback}
      observe(node){observed.add(node)}
      unobserve(node){observed.delete(node)}
    },
    MutationObserver:class{
      constructor(callback){mutations=callback}
      observe(){}
    },
    fetch:async(url,{method})=>{
      requests.push([url,method]);
      return {ok:true,headers:new Map([['Content-Type','video/mp4'],['Content-Length','24000000']])};
    },
    setTimeout,clearTimeout
  });
  assert.ok(observed.has(gallery));
  visibility([{isIntersecting:false,target:gallery}]);
  assert.equal(requests.length,0);
  visibility([{isIntersecting:true,target:gallery}]);
  mutations([{addedNodes:[editor],removedNodes:[]}]);
  assert.ok(observed.has(editor));
  visibility([{isIntersecting:true,target:editor}]);
  assert.deepEqual(requests,[['/trades/1/videos/clip','HEAD']]);
  assert.equal(videos.length,2);
  const probe=videos[1];
  assert.equal(probe.preload,'metadata');
  assert.equal(probe.src,'/trades/1/videos/clip');
  probe.duration=83.7;
  probe.onloadedmetadata();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(gallery.children[0].textContent,'24 MB · 1:23');
  assert.equal(editor.children[0].textContent,'24 MB · 1:23');
  assert.equal(probe.src,undefined);
  assert.equal(probe.loaded,true);
});

test('video submission tracks upload bytes, waits for the save, and allows retries on failure',async()=>{
  const requests=[],navigations=[];
  let eventTarget;
  const {form,submit,error,videoInput,uploadStatus,progress,message,percent,element}=setupUploadForm({
    FormData:class{constructor(form){this.form=form}},
    XMLHttpRequest:class{
      constructor(){
        this.upload=eventTarget();
        Object.assign(this,eventTarget());
        requests.push(this);
      }
      open(method,url){this.opened=[method,url]}
      setRequestHeader(name,value){this.header=[name,value]}
      send(body){this.body=body}
    },
    window:{location:{assign:url=>navigations.push(url)}}
  });
  eventTarget=element;
  videoInput.files=[{name:'clip.mp4',type:'video/mp4',size:10_000_000}];
  const submitForm=()=>form.emit('submit',{preventDefault(){}});
  const saving=submitForm();
  const [request]=requests;
  assert.deepEqual(request.opened,['POST','/trades']);
  assert.deepEqual(request.header,['X-CSRF-Token','csrf-token']);
  assert.equal(request.body.form,form);
  assert.equal(uploadStatus.hidden,false);
  assert.equal(submit.disabled,true);
  await submitForm();
  assert.equal(requests.length,1);

  request.upload.emit('progress',{lengthComputable:false,loaded:300,total:0});
  assert.equal(progress.value,undefined);
  request.upload.emit('progress',{lengthComputable:true,loaded:375,total:1000});
  assert.equal(progress.value,37);
  assert.equal(percent.textContent,'37%');
  request.upload.emit('load');
  assert.equal(progress.value,100);
  assert.match(message.textContent,/Saving record/);
  assert.deepEqual(navigations,[]);

  request.emit('error');
  await saving;
  assert.equal(uploadStatus.hidden,true);
  assert.equal(submit.disabled,false);
  assert.equal(error.hidden,false);
  assert.match(error.textContent,/Unable to upload the video/);
  assert.equal(videoInput.files.length,1);

  const retry=submitForm();
  assert.equal(progress.value,undefined);
  assert.equal(error.hidden,true);
  Object.assign(requests[1],{status:200,responseURL:'http://localhost/'});
  requests[1].emit('load');
  await retry;
  assert.deepEqual(navigations,['http://localhost/']);
});

test('TradingView links render a safe CDN image preview and reject other hosts',()=>{
  const node=()=>({
    children:[],dataset:{},attributes:{},hidden:false,textContent:'',className:'',
    append(...children){this.children.push(...children)},
    replaceChildren(){this.children=[];this.textContent=''},
    setAttribute(name,value){this.attributes[name]=value}
  });
  const input=node(),preview=node(),buttonBindings=[];
  input.value='https://www.tradingview.com/x/ZWvJ4X1B/';
  const form={querySelector:selector=>({
    '[data-tradingview-input]':input,
    '[data-tradingview-preview]':preview
  })[selector]};
  const source=fs.readFileSync(path.join(__dirname,'..','public','app.js'),'utf8');
  const block=source.slice(source.indexOf('function tradingViewSnapshotId'),source.indexOf("document.querySelectorAll('[data-image-upload]')"));
  const context={URL,document:{createElement:node},bindImagePreview:button=>buttonBindings.push(button),form};
  vm.runInNewContext(`${block}\nupdateTradingViewPreview(form)`,context);
  assert.equal(preview.hidden,false);
  assert.equal(preview.children[0].dataset.imageSrc,'https://s3.tradingview.com/snapshots/z/ZWvJ4X1B.png');
  assert.equal(preview.children[0].dataset.tradingViewId,'ZWvJ4X1B');
  assert.equal(preview.children[1].href,'https://www.tradingview.com/x/ZWvJ4X1B/');
  assert.equal(buttonBindings.length,1);

  input.value='https://example.com/x/ZWvJ4X1B/';
  vm.runInNewContext('updateTradingViewPreview(form)',context);
  assert.match(preview.textContent,/valid public TradingView snapshot URL/);
  assert.equal(preview.children.length,0);
});
