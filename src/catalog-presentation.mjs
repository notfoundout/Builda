import { compareCatalogPosition } from '../builda-catalog-organization.mjs';

const clean=(v)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,' ').trim():'';
const groups=new Set(['catalog','category','tier','collection']);

export function catalogTree(state, organization=[], {publicOnly=true,sellableIds}={}) {
  const config=new Map(organization.map(r=>[r.id,r]));
  const nodes=new Map();
  const root=[...config.values()].find(r=>r.kind==='catalog'&&!r.deleted)?.id??null;
  const add=(kind,base,r,parentId)=>{
    if(r?.deleted||(publicOnly&&r?.visible===false))return;
    const {id}=base;
    nodes.set(id,{id,kind,parentId,name:clean(r?.name??base.name),description:clean(r?.description??base.description),
      emoji:clean(r?.emoji),descriptor:clean(r?.descriptor),status:clean(r?.status),separator:clean(r?.separator),
      position:Number.isFinite(r?.position)?r.position:Infinity,children:[]});
  };
  for(const r of config.values())if(['catalog','tier','collection'].includes(r.kind))add(r.kind,r,r,r.parentId??null);
  for(const c of state.categories??[]) {
    if(publicOnly&&c.archived)continue;
    const r=config.get(c.id);
    add('category',c,r,r?.parentId??root);
  }
  const eligibleCategories=new Set((state.categories??[]).filter(c=>!c.archived).map(c=>c.id));
  for(const p of state.products??[]) {
    if(publicOnly&&(!eligibleCategories.has(p.categoryId)||p.active===false||p.archived||p.published===false||(sellableIds&&!sellableIds.has(p.id))))continue;
    const r=config.get(p.id);
    add('product',p,r,r?.parentId??p.categoryId);
  }
  const roots=[];
  for(const node of nodes.values()){
    if(node.parentId===null&&node.kind!=='product')roots.push(node);
    else {
      const parent=nodes.get(node.parentId);
      if(parent&&groups.has(parent.kind))parent.children.push(node);
    }
  }
  const visit=(list)=>list.sort(compareCatalogPosition).flatMap(node=>{
    node.children=visit(node.children);
    return node.kind==='product'||node.children.length?[node]:[];
  });
  return visit(roots);
}

export function catalogVisibleProducts(state,organization) {
  const result=new Set();
  const visit=(nodes)=>nodes.forEach(node=>{
    if(node.kind==='product')result.add(node.id);
    else visit(node.children);
  });
  visit(catalogTree(state,organization));
  return result;
}

export function renderCatalog(tree,{limit=3500}={}) {
  if(!Number.isSafeInteger(limit)||limit<2)throw new RangeError('Catalog page limit must be at least two.');
  const lines=[];
  const visit=(nodes,depth)=>{
    for(const [i,node] of nodes.entries()){
      const indent='  '.repeat(Math.min(6,depth));
      const title=[node.emoji,node.name,node.descriptor,node.status].filter(Boolean).join(' ');
      if(title)lines.push(indent+title);
      if(node.description)lines.push(indent+node.description);
      if(node.children.length)visit(node.children,depth+(title?1:0));
      if(i<nodes.length-1&&(title||node.description)&&node.separator)lines.push(indent+node.separator);
    }
  };
  visit(tree,0);
  const pages=[];
  let page='';
  for(const line of lines){
    if(page&&page.length+1+line.length>limit){pages.push(page);page='';}
    for(const ch of line){
      if(page.length+ch.length>limit){pages.push(page);page='';}
      page+=ch;
    }
    if(page.length<limit)page+='\n';
    else {pages.push(page);page='';}
  }
  if(page.trim())pages.push(page.trimEnd());
  return pages.map(p=>p.trimEnd());
}


export function customerCatalogPages({state,organization,items}) {
  return renderCatalog(catalogTree(state,organization,
    {publicOnly:true,sellableIds:new Set(items.map(item=>item.id))}));
}
