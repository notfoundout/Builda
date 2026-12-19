const button=(text,callback_data)=>({text,callback_data});
const keyboard=rows=>({inline_keyboard:rows.map(row=>row.map(([label,route])=>button(label,route)))});
const section=(label,id)=>[label,'gw:s:'+id];
const form=(label,id)=>[label,'gw:o:'+id];
const screen=(title,rows,parent)=>({title,rows,parent});

export const ownerHomeText='Builda\n\nRecord something, handle an order, or check the business.';
export const mainMenu=keyboard([
  [section('Record activity','record'),['Orders','orders']],
  [section('Check business','check'),section('Manage','manage')],
  [['Saved drafts','gw:drafts']],
]);

// Screens organize existing operations by intent. Transaction authority stays
// with the form and ledger handlers; navigation cannot post any entry.
const screens={
  record:screen('Record activity',[
    [form('Record settled sale','new-cash-sale'),form('Record purchase','new-purchase')],
    [form('Record expense','new-expense'),form('Transfer cash','new-transfer')],
    [section('Other entries','record-all')],
  ]),
  'record-all':screen('Other entries',[
    [form('Record a multi-line sale','new-manual-order'),form('Record cash received','cash-inflow')],
    [['Quick accounting','acct'],section('Corrections & history','fin-history')],
  ],'record'),
  check:screen('Check business',[
    [['Financial summary','owner:money:overview'],form('Stock on hand','inventory-filter')],
    [['Path to $2,400','take-home:path'],['Monthly close','monthly']],
    [section('More analysis','insights')],
  ]),
  manage:screen('Manage',[
    [section('Products','products'),section('Inventory','inventory')],
    [section('Customers','customers'),section('Finances','finances')],
    [section('Settings','settings'),['Help','help']],
  ]),
  products:screen('Products',[
    [form('Add product','product-create'),form('Add category','category-create')],
    [['Browse products','products'],['Browse categories','categories']],
    [section('Archive or restore','catalog-archive'),section('Catalog settings','product-edit')],
  ],'manage'),
  'catalog-archive':screen('Archive or restore',[
    [form('Archive product','product-archive'),form('Archive category','category-archive')],
    [form('Restore product','product-restore'),form('Restore category','category-restore')],
  ],'products'),
  'product-edit':screen('Catalog settings',[
    [form('Description','product-description'),form('Category & attributes','product-classify')],
    [form('Publish or unpublish','product-publish'),form('Stock measurement','product-measure')],
    [section('Category settings','categories'),section('Prices & discounts','product-pricing')],
    [section('Catalog layout','catalog-org')],
  ],'products'),
  'catalog-org':screen('Catalog layout',[
    [form('Add tier','cat-org-tier'),form('Add brand or collection','cat-org-collection')],
    [form('Edit one field','cat-org-edit'),form('Move item','cat-org-move')],
    [form('Reorder items','cat-org-reorder'),section('Visibility & recovery','catalog-org-history')],
    [['Preview customer catalog','co:preview:0']],
  ],'product-edit'),
  'catalog-org-history':screen('Visibility & recovery',[
    [form('Hide or show item','cat-org-visibility')],
    [form('Remove empty group','cat-org-delete'),form('Restore removed group','cat-org-restore')],
  ],'catalog-org'),
  categories:screen('Category settings',[
    [form('Rename category','category-rename'),section('Category fields','category-fields')],
  ],'product-edit'),
  'category-fields':screen('Category fields',[
    [form('Add a field','category-add-field'),form('Edit or remove a field','category-edit-field')],
  ],'categories'),
  'product-pricing':screen('Prices & discounts',[
    [form('Preview a price','product-quote')],
    [form('Set unit price','product-price'),form('Remove unit price','product-price-off')],
    [form('Set quantity discount','discount-set'),form('Remove quantity discount','discount-remove')],
  ],'products'),
  inventory:screen('Inventory',[
    [form('Show stock','inventory-filter'),form('Inspect a product','inventory-summary')],
    [form('Record opening stock','opening-stock'),form('Reconcile physical stock','stock-take')],
    [section('History & losses','stock-history'),section('Suppliers','suppliers')],
    [['Review replenishment','replenish']],
  ],'manage'),
  'stock-history':screen('Stock history & losses',[
    [form('Inventory acquisition history','batch-history'),form('Record loss or damage','record-stock-loss')],
  ],'inventory'),
  suppliers:screen('Suppliers',[
    [form('Review supplier terms','supplier-profile'),form('Record supplier terms','supplier-terms')],
  ],'inventory'),
  customers:screen('Customers',[
    [form('Find a customer','customer-summary'),form('Create customer','new-customer')],
    [form('Edit customer contact or note','edit-customer-profile'),form('Customer purchase history','customer-sales-history')],
    [section('Customer links','customer-links'),section('Credit & loyalty','credit-loyalty')],
  ],'manage'),
  'customer-links':screen('Customer links',[
    [['Review Telegram links','il:list:0'],form('Create link invitation','link-customer')],
    [section('Duplicate profiles','customer-groups')],
  ],'customers'),
  'customer-groups':screen('Duplicate profiles',[
    [form('View grouped profiles','customer-group-view')],
    [form('Group duplicate profiles','customer-group'),form('Separate profiles','customer-ungroup')],
  ],'customer-links'),
  'credit-loyalty':screen('Credit & loyalty',[
    [form('Customer credit history','finance-credit-history'),form('Loyalty history','finance-loyalty')],
    [form('Issue customer credit','finance-credit'),form('Reduce customer credit','finance-credit-adjust')],
    [form('Issue an earned reward','finance-reward-issue'),form('Acknowledge loyalty exception','finance-reward-audit')],
    [form('Reward value review','finance-reward-review')],
  ],'customers'),
  finances:screen('Finances',[
    [['Financial summary','owner:money:overview'],['Monthly close','monthly']],
    [form('Record debt payment coverage','debt-payment-review'),section('Debts','fin-debts')],
    [section('Cash & owner transfers','fin-cash'),section('Bills & assets','fin-assets')],
    [section('Corrections & history','fin-history')],
  ],'manage'),
  'fin-debts':screen('Debts',[
    [form('Debt balance and payment preview','debt-balance-preview')],
    [form('Record existing debt','finance-debt'),form('Record debt interest paid','finance-interest')],
    [['Borrowing & principal payments','ac:lending']],
  ],'finances'),
  'fin-cash':screen('Cash & owner transfers',[
    [form('Open cash account','finance-account'),form('Transfer cash','new-transfer')],
    [form('Record owner contribution','owner-contribution'),form('Record owner withdrawal','owner-withdrawal')],
    [form('Record cash received','cash-inflow')],
  ],'finances'),
  'fin-assets':screen('Bills & assets',[
    [form('Record opening payable','finance-ap'),form('Record opening receivable','finance-ar')],
    [form('Record noncash asset','finance-asset'),form('Adjust asset value','finance-asset-value')],
    [form('Record asset purchase','finance-asset-buy'),form('Record asset disposal','finance-asset-sell')],
    [['Record bill or collection','ac:balances']],
  ],'finances'),
  'fin-history':screen('Corrections & history',[
    [form('Financial activity history','finance-ledger-history'),form('Review and correct an entry','finance-correction')],
    [['Quick accounting','acct']],
  ],'finances'),
  insights:screen('Business insights',[
    [form('Financial milestones','finance-progress'),['Business recommendations','recommend']],
    [form('Model a cash scenario','finance-scenario'),section('Decisions','insight-decisions')],
    [['Path to $2,400','take-home:path']],
  ],'check'),
  'insight-decisions':screen('Decisions',[
    [['Decision history','decisions'],form('Record a business decision','finance-decision')],
    [form('Record a decision outcome','finance-outcome')],
    [form('Track a take-home action','take-home-action'),form('Review a take-home action','take-home-review')],
    [form('Take-home action log','take-home-action-log')],
  ],'insights'),
  settings:screen('Settings',[
    [section('Set up Builda','setup'),form('Reserves & monthly costs','finance-assumptions')],
    [form('Approve fixed loyalty reward','finance-reward-value'),['Saved drafts','gw:drafts']],
    [section('Backups & status','system')],
  ],'manage'),
  setup:screen('Set up Builda\n\nStart with what you know. You can add missing records later.',[
    [section('Opening finances','setup-finance'),section('Catalog & opening stock','setup-stock')],
  ],'settings'),
  'setup-finance':screen('Opening finances',[
    [form('Open cash account','finance-account'),form('Record existing debt','finance-debt')],
    [form('Record opening payable','finance-ap'),form('Record opening receivable','finance-ar')],
    [form('Record noncash asset','finance-asset'),form('Reserves & monthly costs','finance-assumptions')],
  ],'setup'),
  'setup-stock':screen('Catalog & opening stock',[
    [form('Create category','category-create'),form('Create product','product-create')],
    [form('Record opening stock','opening-stock')],
  ],'setup'),
  system:screen('Backups & status',[
    [['Backups','owner:backup-help'],['System status','owner:diagnostics']],
    [['Delivery status','owner:notifications']],
  ],'settings'),
};

export function ownerSectionScreen(id){
  if(!Object.hasOwn(screens,id))return null;
  const {title,rows,parent}=screens[id];
  return {text:title,rows:keyboard(parent?[...rows,[section('Back',parent)]]:rows).inline_keyboard};
}
