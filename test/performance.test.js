const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'..','public','app.js'),'utf8');
const code=source.slice(source.indexOf('function calculatePerformanceStats('),source.indexOf('function renderAnalysis('));
const context=vm.createContext({});
vm.runInContext(code,context);
const calculate=context.calculatePerformanceStats;
const trade=(id,date,pnl,outcome='WIN',currency='USD',extra={})=>({
  id,date,createdAt:`${date}T12:00:00Z`,pnl,outcome,currency,instrument:'TEST',...extra
});
test('performance stats calculate exact averages, monthly results, profit factor and drawdown',()=>{
  const items=[
    trade('1','2026-01-02',100),
    trade('2','2026-01-03',-40,'LOSS'),
    trade('3','2026-01-03',-80,'LOSS'),
    trade('4','2026-02-02',50),
    trade('5','2026-02-03',0,'BREAKEVEN')
  ];
  const stats=calculate(items.slice().reverse());
  assert.equal(stats.net,30);
  assert.equal(stats.averageMonth,15);
  assert.equal(stats.averageTrade,6);
  assert.equal(stats.averageWin,75);
  assert.equal(stats.averageLoss,-60);
  assert.equal(stats.maxDrawdown,120);
  assert.equal(stats.profitFactor,1.25);
  assert.equal(stats.winRate,50);
  assert.equal(stats.profitableDays,2);
  assert.equal(stats.recordedDays,4);
  assert.equal(stats.profitableMonths,1);
  assert.equal(stats.recordedMonths,2);
  assert.equal(stats.bestMonth.date,'2026-02');
  assert.equal(stats.bestMonth.pnl,50);
  assert.equal(stats.worstMonth.pnl,-20);
  assert.equal(stats.bestTrade.id,'1');
  assert.equal(stats.worstTrade.id,'3');
  assert.equal(items[0].id,'1');
});
test('empty data and break-even records do not produce invented ratios',()=>{
  const empty=calculate([]);
  for(const key of ['averageMonth','averageTrade','averageWin','averageLoss','winRate','maxDrawdown','profitFactor','bestTrade','worstTrade','bestMonth','worstMonth','averageR','totalR']){
    assert.equal(empty[key],null,key);
  }
  assert.equal(empty.rCount,0);
  const flat=calculate([trade('1','2026-01-02',0,'BREAKEVEN')]);
  assert.equal(flat.profitFactor,null);
  assert.equal(flat.winRate,null);
  assert.equal(flat.maxDrawdown,0);
  assert.equal(flat.averageTrade,0);
  assert.equal(flat.averageR,null);
});
test('average R uses each trade\'s saved ATM snapshot and account count, ignoring trades without one',()=>{
  const atm={name:'Normal ATR',riskPerAccount:200};
  const items=[
    trade('1','2026-01-02',1000,'WIN','USD',{atm,accountCount:5}),
    trade('2','2026-01-03',-500,'LOSS','USD',{atm,accountCount:5}),
    trade('3','2026-01-04',50)
  ];
  const stats=calculate(items);
  assert.equal(stats.rCount,2);
  assert.equal(stats.totalR,0.5);
  assert.equal(stats.averageR,0.25);
  assert.equal(stats.rAboveZero,1);
  assert.equal(stats.rWinRate,50);
  assert.equal(stats.bestR,1);
  assert.equal(stats.worstR,-0.5);
});
test('R buckets group each realized R value into the correct 1R-wide range and sum per bucket',()=>{
  const atm={name:'Normal ATR',riskPerAccount:200};
  const toTrade=(id,r)=>trade(id,'2026-01-0'+(Number(id)+1),r*200,r>0?'WIN':r<0?'LOSS':'BREAKEVEN','USD',{atm,accountCount:1});
  const items=[toTrade('1',-1),toTrade('2',0),toTrade('3',0.5),toTrade('4',1),toTrade('5',1.9),toTrade('6',2),toTrade('7',2.9),toTrade('8',3),toTrade('9',5)];
  const stats=calculate(items);
  assert.equal(stats.rCount,9);
  const byKey=key=>stats.rBuckets.find(bucket=>bucket.key===key);
  assert.equal(byKey('loss').count,2);
  assert.equal(byKey('loss').totalR,-1);
  assert.equal(byKey('0-1').count,1);
  assert.equal(byKey('0-1').totalR,0.5);
  assert.equal(byKey('1-2').count,2);
  assert.equal(Math.round(byKey('1-2').totalR*10)/10,2.9);
  assert.equal(byKey('2-3').count,2);
  assert.equal(Math.round(byKey('2-3').totalR*10)/10,4.9);
  assert.equal(byKey('3+').count,2);
  assert.equal(byKey('3+').totalR,8);
  assert.equal(stats.rBuckets.reduce((sum,bucket)=>sum+bucket.count,0),9);
});
test('buildRDistributionCard renders a title/subtitle, five stat cells and five bucket bars, plus an empty state',()=>{
  function element(){
    return{children:[],textContent:'',className:'',attributes:{},style:{},
      append(...children){this.children.push(...children)},
      setAttribute(name,value){this.attributes[name]=value}};
  }
  const cardContext=vm.createContext({document:{createElement:()=>element(),createTextNode:text=>({textContent:text})}});
  vm.runInContext(source.slice(source.indexOf('function calculatePerformanceStats('),source.indexOf('function renderPerformanceStats(')),cardContext);
  const atm={name:'Normal ATR',riskPerAccount:200};
  const items=[
    trade('1','2026-01-02',200,'WIN','USD',{atm,accountCount:1}),
    trade('2','2026-01-03',-200,'LOSS','USD',{atm,accountCount:1}),
    ...Array.from({length:5},(_,index)=>trade(String(index+3),`2026-01-${String(index+4).padStart(2,'0')}`,50))
  ];
  const stats=cardContext.calculatePerformanceStats(items);
  const card=cardContext.buildRDistributionCard(stats,{title:'R:R DISTRIBUTION',subtitle:'Sample data'});
  assert.equal(card.children[0].children[0].textContent,'R:R DISTRIBUTION');
  assert.equal(card.children[0].children[1].textContent,'Sample data');
  assert.equal(card.children[0].children[2].textContent,'2 of 7 trades have saved ATM risk. 5 excluded: initial risk was not recorded.');
  const statsRow=card.children[1];
  assert.equal(statsRow.children.length,5);
  assert.equal(statsRow.children[0].children[0].textContent,'TRADES WITH R');
  assert.equal(statsRow.children[0].children[1].textContent,'2 / 7');
  assert.equal(statsRow.children[3].children[0].textContent,'ABOVE 0R');
  assert.equal(statsRow.children[3].children[1].textContent,'50%');
  assert.equal(statsRow.children[3].children[2].textContent,'1 of 2 trades with saved R');
  const bars=card.children[2];
  assert.equal(bars.children.length,5);
  assert.equal(bars.children[0].className,'r-bar-col r-bucket-loss');
  assert.equal(bars.children.at(-1).className,'r-bar-col r-bucket-3plus');
  const empty=cardContext.buildRDistributionCard({rCount:0},{emptyMessage:'Nothing here'});
  assert.equal(empty.children.length,1);
  assert.equal(empty.children[0].textContent,'Nothing here');
  const noRisk=cardContext.buildRDistributionCard(cardContext.calculatePerformanceStats(items.filter(item=>!item.atm)),{title:'R:R DISTRIBUTION'});
  assert.equal(noRisk.children[0].children[1].textContent,'0 of 5 trades have saved ATM risk. 5 excluded: initial risk was not recorded.');
});
test('only wins, only losses, and inconsistent outcomes use the documented formulas',()=>{
  const wins=calculate([trade('1','2026-01-02',10),trade('2','2026-01-03',20)]);
  assert.equal(wins.profitFactor,Infinity);
  assert.equal(wins.averageLoss,null);
  assert.equal(wins.maxDrawdown,0);
  const losses=calculate([trade('1','2026-01-02',-10,'LOSS'),trade('2','2026-01-03',-20,'LOSS')]);
  assert.equal(losses.profitFactor,0);
  assert.equal(losses.maxDrawdown,30);
  assert.equal(losses.averageWin,null);
  const inconsistent=calculate([trade('1','2026-01-02',-10,'WIN')]);
  assert.equal(inconsistent.winRate,100);
  assert.equal(inconsistent.averageLoss,-10);
  assert.equal(inconsistent.averageWin,null);
});
test('same-day chronology and zero-recorded-month gaps are respected',()=>{
  const first=trade('1','2026-01-02',10);
  const second={...trade('2','2026-01-02',-5,'LOSS'),createdAt:'2026-01-02T13:00:00Z'};
  const third=trade('3','2026-03-02',-5,'LOSS');
  const stats=calculate([third,second,first]);
  assert.equal(stats.maxDrawdown,10);
  assert.equal(stats.averageMonth,0);
  assert.equal(stats.recordedMonths,2);
  assert.equal(stats.recordedDays,2);
  assert.equal(stats.profitableDays,1);
});
test('rendered cards filter currencies and expose every requested statistic with unavailable labels',()=>{
  function element(){
    return{children:[],textContent:'',classList:{add(){}},append(...children){this.children.push(...children)},replaceChildren(){this.children=[]}};
  }
  const nodes={performanceStats:element(),performanceStatsCaption:element()};
  const renderer=vm.createContext({
    document:{getElementById:id=>nodes[id],createElement:()=>element()},
    analysisPeriodLabel:{textContent:'All recorded trades'},
    formatPnl:(value,currency)=>`${currency} ${Number(value).toFixed(2)}`
  });
  vm.runInContext(code,renderer);
  renderer.renderPerformanceStats([
    trade('1','2026-01-02',10),trade('2','2026-01-02',900,'WIN','EUR')
  ],'USD');
  const cards=nodes.performanceStats.children.flatMap(group=>group.children[1].children);
  assert.equal(cards.length,19);
  const value=label=>cards.find(card=>card.children[0].textContent===label).children[1].textContent;
  assert.equal(value('NET PROFIT'),'USD 10.00');
  assert.equal(value('TRADES'),'1');
  assert.equal(value('PROFIT FACTOR'),'∞');
  for(const name of ['CURRENT BALANCE','DEPOSITS','WITHDRAWALS','AVERAGE TRADE DURATION']){
    const card=cards.find(card=>card.children[0].textContent===name);
    assert.equal(card.children[1].textContent,'—');
    assert.match(card.children[2].textContent,/Unavailable:/);
  }
  assert.match(nodes.performanceStatsCaption.textContent,/USD/);
});
test('account tracker cards follow managed IDs and currency while period totals retain combined P&L',()=>{
  const card=(id,currency)=>{
    const period={textContent:''};
    return {hidden:false,dataset:{accountStats:id,currency},period,querySelector:()=>period};
  };
  const cards=[card('a','USD'),card('b','USD'),card('c','EUR'),card('empty','USD')];
  const empty={hidden:true};
  const renderer=vm.createContext({
    document:{getElementById:id=>id==='accountPerformance'?{querySelectorAll:()=>cards}:empty},
    selectedAnalysisAccounts:new Set(['managed:a','managed:empty']),selectedAnalysisCurrency:'USD',
    formatPnl:(value,currency)=>`${currency} ${Number(value).toFixed(2)}`
  });
  vm.runInContext(source.slice(source.indexOf('function calculatePerformanceStats('),source.indexOf('function showStrategyTrades(')),renderer);
  const records=[
    trade('1','2026-01-02',100,'WIN','USD',{accounts:[{accountId:'a'},{accountId:'b'}],accountCount:2}),
    trade('2','2026-01-03',-30,'LOSS','USD',{accounts:[{accountId:'a'}],accountCount:1}),
    trade('3','2026-01-02',900,'WIN','EUR',{accounts:[{accountId:'c'}],accountCount:1})
  ];
  const before=JSON.stringify(records);
  renderer.renderAccountPerformance(records);
  assert.deepEqual(cards.map(card=>card.hidden),[false,true,true,false]);
  assert.match(cards[0].period.textContent,/2 linked trades.*50.0% win rate.*USD 70.00 combined P&L/);
  assert.match(cards[3].period.textContent,/0 linked trades.*Win rate unavailable/);
  assert.equal(empty.hidden,true);
  assert.equal(JSON.stringify(records),before);
  renderer.selectedAnalysisAccounts=new Set(['account:Legacy']);
  renderer.renderAccountPerformance(records);
  assert.ok(cards.every(card=>card.hidden));
  assert.equal(empty.hidden,false);
  renderer.selectedAnalysisAccounts=new Set(['managed:c']);
  renderer.selectedAnalysisCurrency='EUR';
  renderer.renderAccountPerformance(records);
  assert.deepEqual(cards.map(card=>card.hidden),[true,true,false,true]);
  assert.match(cards[2].period.textContent,/EUR 900.00 combined P&L/);
});
test('account selection scopes analysis metrics, charts and strategy records without splitting P&L',()=>{
  function element(){
    return {
      children:[],textContent:'',value:'',style:{},attributes:{},dataset:{},classList:{add(){},toggle(){}},
      append(...children){this.children.push(...children)},
      replaceChildren(){this.children=[]},setAttribute(name,value){this.attributes[name]=value}
    };
  }
  const nodes=Object.fromEntries([
    'performanceStats','performanceStatsCaption','analysisSessionBreakdown','analysisRBreakdown','currentWinStreak','currentLossStreak',
    'bestWinStreak','worstLossStreak','accountPerformance','accountPerformanceEmpty'
  ].map(id=>[id,element()]));
  nodes.accountPerformance.querySelectorAll=()=>[];
  const items=[
    {...trade('1','2026-01-02',150),account:' Apex ',accountCount:5,followedPlan:true,session:'London'},
    {...trade('2','2026-01-03',-30,'LOSS'),account:'Apex',accountCount:15,followedPlan:false,session:'New York'},
    {...trade('3','2026-01-04',900),account:'Personal',session:'London'},
    {...trade('4','2026-01-05',20),account:'Unassigned'},
    {...trade('5','2026-01-06',-5,'LOSS'),account:'   '},
    trade('6','2026-01-07',10),
    {...trade('7','2025-12-01',50),account:'Apex'},
    {...trade('8','2026-01-08',80,'WIN','EUR'),account:'Apex'}
  ];
  const renderer=vm.createContext({
    document:{getElementById:id=>nodes[id],createElement:()=>element()},
    analysisSessionBreakdown:nodes.analysisSessionBreakdown,
    analysisRBreakdown:nodes.analysisRBreakdown,
    trades:items,managedAccounts:[],noSetupEntries:[{date:'2026-01-01'}],
    allAnalysisAccountKeys:new Set(['account:Apex','account:Personal','account:Unassigned','unassigned']),
    analysisAccountLabels:new Map([['account:Apex','Apex'],['account:Personal','Personal'],['account:Unassigned','Unassigned'],['unassigned','Unassigned']]),
    selectedAnalysisAccounts:new Set(['account:Apex']),analysisCurrency:element(),
    analysisNoSetupCount:element(),analysisTradeCount:element(),analysisWinRate:element(),
    analysisPlanRate:element(),analysisNetPnl:element(),analysisPeriodLabel:element(),
    outcomeBreakdown:element(),dailyBars:element(),dailyAnalysisCaption:element(),
    analysisRange:'month',selectedAnalysisCurrency:'USD',analysisRangeButtons:[],
    current:new Date(2026,0,1),title:{textContent:'January 2026'},
    formatPnl:(value,currency)=>`${currency} ${Number(value).toFixed(2)}`,
    currencyTotals:records=>records.reduce((totals,record)=>
      totals.set(record.currency,(totals.get(record.currency)||0)+record.pnl),new Map()),
    renderEquityChart(records,currency){renderer.chart={records,currency}},
    renderStrategyAnalysis(records,label,allRecords){renderer.strategy={records,label,allRecords}}
  });
  vm.runInContext(source.slice(source.indexOf('function getAccountRecords('),source.indexOf('function appendSvg(')),renderer);
  vm.runInContext(source.slice(source.indexOf('function calculatePerformanceStats('),source.indexOf('function showStrategyTrades(')),renderer);
  vm.runInContext(source.slice(source.indexOf('function renderAnalysis('),source.indexOf('function showDay(')),renderer);
  const value=label=>nodes.performanceStats.children.flatMap(group=>group.children[1].children)
    .find(card=>card.children[0].textContent===label).children[1].textContent;
  const ids=records=>Array.from(records,record=>record.id);
  renderer.renderAnalysis();
  assert.equal(value('NET PROFIT'),'USD 120.00');
  assert.equal(value('TRADES'),'2');
  assert.equal(renderer.analysisTradeCount.textContent,'3');
  assert.equal(renderer.analysisWinRate.textContent,'67%');
  assert.equal(renderer.analysisPlanRate.textContent,'50%');
  assert.deepEqual(nodes.analysisSessionBreakdown.children.map(row=>row.children[0].children[1].textContent),
    ['1 trade · 33.3%','1 trade · 33.3%','1 trade · 33.3%']);
  assert.deepEqual(nodes.analysisSessionBreakdown.children.map(row=>row.children[0].children[0].textContent),
    ['London','New York','Not recorded']);
  assert.equal(nodes.currentLossStreak.textContent,'0');
  assert.equal(nodes.worstLossStreak.textContent,'1');
  assert.deepEqual(ids(renderer.chart.records),['1','2','8']);
  assert.equal(renderer.chart.currency,'USD');
  assert.deepEqual(ids(renderer.strategy.allRecords),['1','2','7','8']);
  assert.match(renderer.strategy.label,/January 2026 · Apex/);
  assert.equal(renderer.dailyBars.children.length,3);
  assert.equal(renderer.analysisNoSetupCount.textContent,'1');

  renderer.selectedAnalysisAccounts=new Set(['account:Apex','account:Personal']);
  renderer.renderAnalysis();
  assert.deepEqual(ids(renderer.chart.records),['1','2','3','8']);
  assert.equal(renderer.analysisTradeCount.textContent,'4');
  assert.match(renderer.strategy.label,/January 2026 · 2 accounts/);

  renderer.analysisRange='all';
  renderer.selectedAnalysisAccounts=new Set(['account:Apex']);
  renderer.renderAnalysis();
  assert.equal(value('NET PROFIT'),'USD 170.00');
  renderer.selectedAnalysisAccounts=new Set(['unassigned']);
  renderer.renderAnalysis();
  assert.deepEqual(ids(renderer.chart.records),['5','6']);
  assert.equal(value('NET PROFIT'),'USD 5.00');
  assert.equal(nodes.analysisSessionBreakdown.children[0].children[0].children[1].textContent,'2 trades · 100.0%');
  assert.equal(nodes.analysisSessionBreakdown.children[0].children[0].children[0].textContent,'Not recorded');
  renderer.selectedAnalysisAccounts=new Set(['account:Unassigned']);
  renderer.renderAnalysis();
  assert.deepEqual(ids(renderer.chart.records),['4']);
  renderer.selectedAnalysisAccounts=new Set(['account:Personal']);
  renderer.analysisRange='day';
  renderer.selectedCalendarDate='2026-01-02';
  renderer.renderAnalysis();
  assert.equal(value('TRADES'),'0');
  assert.equal(value('NET PROFIT'),'—');
  assert.equal(renderer.analysisCurrency.attributes['aria-disabled'],'true');
  renderer.selectedAnalysisAccounts=new Set(renderer.allAnalysisAccountKeys);
  renderer.analysisRange='all';
  renderer.selectedAnalysisCurrency='USD';
  renderer.renderAnalysis();
  assert.equal(renderer.analysisTradeCount.textContent,'8');
  assert.equal(value('NET PROFIT'),'USD 1095.00');
  assert.equal(renderer.analysisNoSetupCount.textContent,'1');
});
