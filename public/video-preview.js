function formatVideoSize(bytes){
  const [divisor,unit]=bytes>=1e9?[1e9,'GB']:bytes>=1e6?[1e6,'MB']:bytes>=1e3?[1e3,'KB']:[1,'B'];
  return `${(bytes/divisor).toLocaleString(undefined,{maximumFractionDigits:2})} ${unit}`;
}

function formatVideoDuration(duration){
  if(!Number.isFinite(duration)||duration<0)return 'Duration unavailable';
  const seconds=Math.floor(duration);
  const minutes=Math.floor(seconds/60);
  const remainder=String(seconds%60).padStart(2,'0');
  return minutes<60?`${minutes}:${remainder}`:`${Math.floor(minutes/60)}:${String(minutes%60).padStart(2,'0')}:${remainder}`;
}

(()=>{
  const dialog=document.createElement('dialog');
  dialog.className='video-preview-dialog';
  dialog.setAttribute('aria-label','Screen recording preview');
  const toolbar=document.createElement('div');
  toolbar.className='video-preview-toolbar';
  const title=document.createElement('span');
  title.className='video-preview-dialog-title';
  title.textContent='SCREEN RECORDING';
  const closeForm=document.createElement('form');
  closeForm.method='dialog';
  const closeButton=document.createElement('button');
  closeButton.type='submit';
  closeButton.className='ghost';
  closeButton.textContent='CLOSE';
  closeForm.append(closeButton);
  toolbar.append(title,closeForm);
  const video=document.createElement('video');
  video.controls=true;
  video.playsInline=true;
  video.preload='metadata';
  dialog.append(toolbar,video);
  document.body.append(dialog);
  let activeTrigger=null;

  const readSize=async url=>{
    try{
      const response=await fetch(url,{method:'HEAD'});
      const length=response.headers.get('Content-Length');
      if(response.ok&&response.headers.get('Content-Type')?.startsWith('video/')&&length!==null&&/^\d+$/.test(length)){
        return formatVideoSize(Number(length));
      }
    }catch{
      return 'Size unavailable';
    }
    return 'Size unavailable';
  };
  const readDuration=url=>new Promise(resolve=>{
    const probe=document.createElement('video');
    const finish=()=>{
      clearTimeout(timeout);
      probe.onloadedmetadata=probe.ondurationchange=probe.onerror=null;
      resolve(formatVideoDuration(probe.duration));
      probe.removeAttribute('src');
      probe.load();
    };
    const timeout=setTimeout(finish,15000);
    probe.preload='metadata';
    probe.onloadedmetadata=probe.ondurationchange=()=>{
      if(Number.isFinite(probe.duration))finish();
    };
    probe.onerror=finish;
    probe.src=url;
  });
  const metadata=new Map();
  const selector='[data-video-preview][data-video-src]';
  const observer=new IntersectionObserver(entries=>{
    for(const {isIntersecting,target} of entries){
      if(!isIntersecting)continue;
      observer.unobserve(target);
      if(!target.isConnected||target.querySelector('.video-preview-meta'))continue;
      const badge=document.createElement('span');
      badge.className='video-preview-meta';
      badge.textContent='Loading video details…';
      target.append(badge);
      const url=target.dataset.videoSrc;
      if(!metadata.has(url))metadata.set(url,[readSize(url),readDuration(url)]);
      const details=['Reading size…','Reading duration…'];
      metadata.get(url).forEach((value,index)=>value.then(detail=>{
        details[index]=detail;
        badge.textContent=details.join(' · ');
        target.setAttribute('aria-description',badge.textContent);
      }));
    }
  });
  document.querySelectorAll(selector).forEach(trigger=>observer.observe(trigger));
  const visitTriggers=(node,visit)=>{
    if(node.nodeType!==1)return;
    if(node.matches(selector))visit(node);
    node.querySelectorAll(selector).forEach(visit);
  };
  new MutationObserver(records=>{
    for(const {addedNodes,removedNodes} of records){
      removedNodes.forEach(node=>visitTriggers(node,trigger=>{
        if(!trigger.isConnected)observer.unobserve(trigger);
      }));
      addedNodes.forEach(node=>visitTriggers(node,trigger=>{
        if(trigger.isConnected&&!trigger.querySelector('.video-preview-meta'))observer.observe(trigger);
      }));
    }
  }).observe(document.body,{childList:true,subtree:true});

  document.addEventListener('click',event=>{
    const trigger=event.target.closest('[data-video-preview]');
    if(!trigger||dialog.open)return;
    activeTrigger=trigger;
    video.replaceChildren();
    const source=document.createElement('source');
    source.src=trigger.dataset.videoSrc;
    source.type=trigger.dataset.videoMime;
    video.append(source);
    title.textContent=trigger.getAttribute('aria-label')||'SCREEN RECORDING';
    dialog.showModal();
    video.load();
  });
  dialog.addEventListener('click',event=>{
    if(event.target===dialog)dialog.close();
  });
  dialog.addEventListener('close',()=>{
    video.pause();
    video.replaceChildren();
    video.load();
    if(activeTrigger&&activeTrigger.isConnected)activeTrigger.focus();
    activeTrigger=null;
  });
})();
