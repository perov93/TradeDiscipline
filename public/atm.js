document.querySelectorAll('[data-atm-select]').forEach(select=>{
  const form=select.form;
  const result=form.querySelector('[data-atm-result]');
  const update=()=>{
    const option=select.selectedOptions[0];
    const risk=Number(option.dataset.risk);
    const count=Number(form.elements.accountCount.value);
    const pnl=Number(form.elements.pnl.value);
    const currency=form.elements.currency.value.trim().toUpperCase();
    if(!risk){
      result.textContent='ATM presets are for MNQ and require USD P&L.';
      return;
    }
    let text=`Initial risk: $${risk.toFixed(2)} per account.`;
    if(currency!=='USD')text+=' Select USD currency to use this preset.';
    else if(Number.isInteger(count)&&count>0&&Number.isFinite(pnl)){
      text+=` Combined initial risk: $${(risk*count).toFixed(2)}. Realized: ${(pnl/(risk*count)).toFixed(2)}R.`;
    }
    result.textContent=text;
  };
  select.addEventListener('change',update);
  ['accountCount','pnl','currency'].forEach(name=>form.elements[name].addEventListener('input',update));
  update();
});

function atmRenumberTargets(container){
  [...container.children].forEach((row,index)=>{
    const label=row.querySelector('[data-atm-target-label]');
    if(label)label.textContent='TARGET '+(index+1);
    const presetKey=row.dataset.presetKey||'x';
    row.querySelectorAll('input,select').forEach(field=>{
      if(field.name)field.name=field.name.replace(/targets\[[^\]]*\]/,'targets['+index+']');
    });
    row.querySelectorAll('input[type=radio]').forEach(radio=>{
      const newId='sm-'+presetKey+'-'+index+'-'+radio.value;
      const oldLabel=row.querySelector('label[for="'+radio.id+'"]');
      radio.id=newId;
      if(oldLabel)oldLabel.setAttribute('for',newId);
    });
  });
}
function atmBindRemove(row){
  const button=row.querySelector('[data-atm-remove-target]');
  if(!button||button.dataset.bound)return;
  button.dataset.bound='1';
  button.addEventListener('click',()=>{
    const container=row.parentElement;
    if(container.children.length<=1)return;
    row.remove();
    atmRenumberTargets(container);
  });
}
document.querySelectorAll('[data-atm-target]').forEach(atmBindRemove);
document.querySelectorAll('[data-atm-preset-form]').forEach(form=>{
  const container=form.querySelector('[data-atm-targets]');
  const initialRows=[...container.children].map(row=>row.cloneNode(true));
  form.addEventListener('reset',()=>{
    container.replaceChildren(...initialRows.map(row=>row.cloneNode(true)));
    [...container.children].forEach(row=>{
      delete row.querySelector('[data-atm-remove-target]').dataset.bound;
      atmBindRemove(row);
    });
    atmRenumberTargets(container);
  });
});
document.querySelectorAll('[data-atm-add-target]').forEach(button=>{
  button.addEventListener('click',()=>{
    const form=button.closest('form');
    const container=form?.querySelector('[data-atm-targets]');
    const template=document.querySelector('[data-atm-target-template]');
    if(!container||!template)return;
    if(container.children.length>=20)return;
    const idField=form.querySelector('input[name="id"]');
    const presetKey=idField?idField.value:(form.dataset.newKey||(form.dataset.newKey='new'+Date.now()));
    const nextIndex=container.children.length;
    const html=template.innerHTML.replaceAll('__INDEX__',String(nextIndex)).replaceAll('__PRESET__',presetKey);
    const wrapper=document.createElement('div');
    wrapper.innerHTML=html.trim();
    const row=wrapper.firstElementChild;
    container.append(row);
    atmBindRemove(row);
  });
});
