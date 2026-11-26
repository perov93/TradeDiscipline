document.querySelectorAll('[data-account-selector]').forEach(container=>{
  const form=container.closest('form');
  const mode=container.querySelector('[data-accounts-mode]');
  const accounts=container.querySelector('select[data-account-ids]');
  const saved=container.querySelector('[data-account-selection]');
  const error=container.querySelector('[data-account-error]');
  const count=form.elements.accountCount;
  function update(){
    const managed=mode.value==='managed';
    container.querySelector('[data-managed-accounts]').hidden=!managed;
    container.querySelector('[data-legacy-account]').hidden=managed;
    accounts.disabled=!managed;
    accounts.required=managed;
    count.readOnly=managed;
    if(managed)count.value=String(accounts.selectedOptions.length);
    count.dispatchEvent(new Event('input',{bubbles:true}));
  }
  mode.addEventListener('change',update);
  accounts.addEventListener('change',()=>{
    saved.value='';
    error.hidden=true;
    update();
  });
  saved.addEventListener('change',()=>{
    error.hidden=true;
    if(!saved.value)return;
    const ids=JSON.parse(saved.selectedOptions[0].dataset.accountIds);
    const options=[...accounts.options];
    if(ids.some(id=>!options.some(option=>option.value===id&&option.dataset.archived!=='true'))){
      error.textContent='This selection contains archived or unavailable accounts. Update it in Settings before using it.';
      error.hidden=false;
      saved.value='';
      return;
    }
    options.forEach(option=>{option.selected=ids.includes(option.value)});
    form.elements.currency.value=accounts.selectedOptions[0].dataset.currency;
    form.elements.currency.dispatchEvent(new Event('input',{bubbles:true}));
    update();
  });
  form.addEventListener('accounts:edit',event=>{
    const trade=event.detail;
    const selected=new Set((trade.accounts||[]).map(account=>String(account.accountId)));
    mode.value=selected.size?'managed':'legacy';
    saved.value='';
    error.hidden=true;
    [...accounts.options].forEach(option=>{
      option.selected=selected.has(option.value);
      option.disabled=option.dataset.archived==='true'&&!option.selected;
    });
    update();
  });
  update();
});