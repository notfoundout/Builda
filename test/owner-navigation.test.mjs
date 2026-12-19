import test from 'node:test';
import assert from 'node:assert/strict';
import { mainMenu, ownerSectionScreen } from '../src/owner-navigation.mjs';
import { ownerMoneyPage, isOwnerMoneyRoute } from '../src/owner-money.mjs';
import { catalogWorkflows } from '../src/catalog-workflows.mjs';
import { catalogOrganizationWorkflows } from '../src/catalog-organization-workflows.mjs';
import { financeWorkflows } from '../src/finance-workflows.mjs';
import { operationsWorkflows } from '../src/operations-workflows.mjs';
import { customerAliasWorkflows } from '../src/customer-alias-workflows.mjs';
import { routineWorkflows } from '../src/routine-workflows.mjs';
import { takeHomeTrackingWorkflows } from '../src/take-home-tracking.mjs';

test('all owner lanes lead to real forms and keep primary screens short',()=>{
  const routes=new Set(), seen=new Set();
  const all=[...catalogWorkflows,...catalogOrganizationWorkflows,...financeWorkflows,...operationsWorkflows,...customerAliasWorkflows,...routineWorkflows,...takeHomeTrackingWorkflows];
  function visit(buttons){
    for(const b of buttons.flat()){
      assert.ok(b.text.length<=61);
      assert.ok(Buffer.byteLength(b.callback_data)<=64);
      assert.ok(!b.text.startsWith('/'));
      routes.add(b.callback_data);
      if(b.callback_data.startsWith('gw:s:')&&!seen.has(b.callback_data)){
        seen.add(b.callback_data);
        const screen=ownerSectionScreen(b.callback_data.slice(5));
        assert.ok(screen,b.callback_data);
        assert.ok(screen.rows.flat().length<=8, b.callback_data+' should fit on mobile');
        visit(screen.rows);
      }
    }
  }
  visit(mainMenu.inline_keyboard);
  for(const route of routes){
    if(route.startsWith('gw:o:'))assert.ok(all.some(w=>'gw:o:'+w.id===route),route);
  }
  const equivalent={
    'finance-summary':'owner:money:overview','finance-insights':'recommend','finance-replenish':'replenish',
  };
  for(const w of all)assert.ok(routes.has(equivalent[w.id]??'gw:o:'+w.id),w.id+' is not reachable');
});

test('owner financial pages use existing balances, preserve unknowns and offer a way back',()=>{
  const state={accounts:[{domain:'business'}],
    summary:{businessCash:78000,personalCash:0,deployable:null,liquidity:{
      protections:{scheduledDebt:null,operatingReserve:50000},
      blockers:['Current payment coverage is missing for business debt'],
    }},monthly:[{month:'2026-11',revenue:10000,grossProfit:7500,netProfit:5000,businessCashFlow:-9000}]};
  const overview=ownerMoneyPage('owner:money:overview',state);
  assert.match(overview.text,/Recorded business cash: \$780.00/);
  assert.match(overview.text,/Available after protections: Not established/);
  assert.match(overview.text,/Latest recorded net profit: \$50.00/);
  const cash=ownerMoneyPage('owner:money:cash',state);
  assert.match(cash.text,/Operating reserve: \$500.00/);
  assert.match(cash.text,/Verified debt payments: Not established/);
  assert.match(cash.text,/Check: Current payment coverage is missing/);
  assert.equal(cash.keyboard.inline_keyboard.at(-1)[0].callback_data,'owner:money:overview');
  assert.match(ownerMoneyPage('owner:money:balances',state).text,/Personal cash: Not established/);
  assert.match(ownerMoneyPage('owner:money:profit',state).text,/cash activity: -\$90.00/);
  assert.equal(isOwnerMoneyRoute('owner:money:profit:extra'),false);
});
