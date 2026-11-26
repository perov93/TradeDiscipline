const settingsPanel=document.getElementById('settings');
if(settingsPanel){
  const navButtons=[...settingsPanel.querySelectorAll('[data-st-jump]')];
  const navSections=navButtons.map(button=>({button,section:document.getElementById(button.dataset.stJump)}));
  const sectionNav=settingsPanel.querySelector('.st-nav');
  let activeNavButton;
  const setActiveSection=button=>{
    if(activeNavButton!==button){
      activeNavButton=button;
      navSections.forEach(({button:item,section})=>{
        const active=item===button;
        item.classList.toggle('is-on',active);
        section.classList.toggle('is-active',active);
        if(active)item.setAttribute('aria-current','location');
        else item.removeAttribute('aria-current');
      });
    }
    if(sectionNav.scrollWidth>sectionNav.clientWidth){
      const itemBounds=button.getBoundingClientRect(),navBounds=sectionNav.getBoundingClientRect();
      if(itemBounds.left<navBounds.left)sectionNav.scrollLeft+=itemBounds.left-navBounds.left;
      else if(itemBounds.right>navBounds.right)sectionNav.scrollLeft+=itemBounds.right-navBounds.right;
    }
  };
  const updateActiveSection=()=>{
    if(settingsPanel.hidden||!navSections.length)return;
    const scroller=document.scrollingElement;
    const scrollPadding=getComputedStyle(scroller).scrollPaddingTop;
    const activationLine=parseFloat(getComputedStyle(navSections[0].section).scrollMarginTop)+(scrollPadding==='auto'?0:parseFloat(scrollPadding))+1;
    let active=navSections[0];
    navSections.forEach(item=>{
      if(item.section.getBoundingClientRect().top<=activationLine)active=item;
    });
    if(scroller.scrollTop>0&&Math.ceil(scroller.scrollTop+scroller.clientHeight)>=scroller.scrollHeight-1)active=navSections[navSections.length-1];
    setActiveSection(active.button);
  };
  let scrollFrame=0;
  const scheduleActiveSection=()=>{
    if(scrollFrame)return;
    scrollFrame=requestAnimationFrame(()=>{
      scrollFrame=0;
      updateActiveSection();
    });
  };
  window.addEventListener('scroll',scheduleActiveSection,{passive:true});
  window.addEventListener('resize',scheduleActiveSection);
  settingsPanel.addEventListener('toggle',scheduleActiveSection,true);
  new ResizeObserver(scheduleActiveSection).observe(settingsPanel);
  new MutationObserver(scheduleActiveSection).observe(settingsPanel,{attributes:true,attributeFilter:['hidden']});
  scheduleActiveSection();
  navButtons.forEach(button=>button.addEventListener('click',()=>{
    const target=document.getElementById(button.dataset.stJump);
    target.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});
    setActiveSection(button);
  }));
  const trackers=new Map();
  settingsPanel.querySelectorAll('[data-account-tracker-open]').forEach(button=>button.addEventListener('click',event=>{
    event.preventDefault();
    event.stopPropagation();
    const row=button.closest('.st-item');
    row.open=true;
    const target=row.querySelector('[data-account-journal]');
    target.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});
    target.focus({preventScroll:true});
  }));
  settingsPanel.querySelectorAll('[data-lifecycle-form]').forEach(form=>{
    const kind=form.querySelector('[data-lifecycle-kind]');
    const amount=form.querySelector('[data-lifecycle-amount]');
    const input=amount.querySelector('input');
    const update=()=>{
      const payout=kind.value==='payout';
      amount.hidden=!payout;
      input.disabled=!payout;
      input.required=payout;
    };
    kind.addEventListener('change',update);
    form.addEventListener('reset',()=>queueMicrotask(update));
    update();
  });
  settingsPanel.querySelectorAll('[data-tracking-enabled]').forEach(toggle=>{
    const form=toggle.closest('form');
    const controls=form.querySelector('[data-tracking-controls]');
    const note=form.querySelector('[data-tracking-availability]');
    const update=()=>{
      const ready=toggle.dataset.trackingReady==='true';
      const ended=toggle.dataset.trackingEnded==='true';
      const available=ready&&!ended&&['evaluation','funded'].includes(form.elements.type.value)&&form.elements.currency.value.trim().toUpperCase()==='USD';
      toggle.disabled=!available;
      controls.disabled=!available||!toggle.checked;
      note.textContent=!ready?'Restart the app server to enable saving account tracking.':
        ended?'This attempt has ended. Create a new profile to track another attempt.':
        available?'Journal-based estimates only. Passing, failure, funding and payouts are not broker-confirmed.':
        'Apex tracking requires a USD evaluation or funded account. Saving this account will turn tracking off.';
    };
    form.addEventListener('change',update);
    form.elements.currency.addEventListener('input',update);
    update();
    trackers.set(form,update);
  });
  const pickers=new Map();
  settingsPanel.querySelectorAll('[data-st-selection]').forEach(form=>{
    const cards=[...form.querySelectorAll('.st-pick-card')];
    const hint=form.querySelector('[data-st-pick-hint]');
    const count=form.querySelector('[data-st-pick-count]');
    const submit=form.querySelector('button[type="submit"]:not([form])');
    const update=()=>{
      const checked=cards.filter(card=>card.querySelector('input').checked);
      const currencies=new Set(checked.map(card=>card.dataset.currency));
      const currency=checked.length?checked[0].dataset.currency:'';
      cards.forEach(card=>{
        const input=card.querySelector('input');
        const blocked=!input.checked&&Boolean(currency)&&card.dataset.currency!==currency;
        input.disabled=blocked;
        input.setCustomValidity('');
        card.classList.toggle('is-blocked',blocked);
      });
      const invalid=!checked.length||currencies.size>1;
      const message=!cards.length?'Add an active trading account first.':
        currencies.size>1?'A selection must use one currency.':
        !checked.length?'Pick at least one account. A group must use one currency.':
        `${checked.length} selected · ${currency}. Other currencies are unavailable in this group.`;
      const validationCard=checked[0]||cards[0];
      if(validationCard)validationCard.querySelector('input').setCustomValidity(invalid?message:'');
      count.textContent=`${checked.length} SELECTED`;
      hint.textContent=message;
      hint.classList.toggle('is-error',!cards.length||currencies.size>1);
      submit.disabled=!cards.length;
      return !invalid;
    };
    form.addEventListener('change',update);
    update();
    pickers.set(form,update);
  });
  const mainForm=settingsPanel.querySelector('[data-st-form]');
  const savebar=settingsPanel.querySelector('[data-st-savebar]');
  const saveText=settingsPanel.querySelector('[data-st-savebar-text]');
  const discard=settingsPanel.querySelector('[data-st-discard]');
  const initialText=saveText.textContent;
  const serialize=form=>JSON.stringify([...new FormData(form).entries()]);
  const originals=new Map([mainForm,...settingsPanel.querySelectorAll('.st-editor')].map(form=>[form,serialize(form)]));
  let submitting=false;
  const updateDirty=()=>{
    const dirty=serialize(mainForm)!==originals.get(mainForm);
    savebar.classList.toggle('is-dirty',dirty);
    discard.hidden=!dirty;
    saveText.textContent=dirty?'You have unsaved settings changes':initialText;
  };
  mainForm.addEventListener('input',updateDirty);
  mainForm.addEventListener('change',updateDirty);
  discard.addEventListener('click',()=>{
    mainForm.reset();
    updateDirty();
  });
  settingsPanel.querySelectorAll('[data-st-cancel]').forEach(button=>button.addEventListener('click',()=>{
    const form=button.closest('form');
    form.reset();
    if(pickers.has(form))pickers.get(form)();
    if(trackers.has(form))trackers.get(form)();
    const details=button.closest('details');
    details.open=false;
    details.querySelector('summary').focus();
  }));
  settingsPanel.addEventListener('submit',event=>{
    const form=event.target;
    if(pickers.has(form)&&!pickers.get(form)()){
      event.preventDefault();
      form.querySelector('[data-st-pick-hint]').classList.add('is-error');
      form.reportValidity();
      return;
    }
    if(originals.has(form)&&!event.defaultPrevented)submitting=true;
  });
  window.addEventListener('beforeunload',event=>{
    if(!submitting&&[...originals].some(([form,original])=>serialize(form)!==original)){
      event.preventDefault();
      event.returnValue='';
    }
  });
}
