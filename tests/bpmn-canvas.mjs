import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.OPENPROCESS_BROWSER || undefined});
try {
  const page=await browser.newPage({viewport:{width:1400,height:1000}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const files=new Set(['canvas.js','canvas.css','geometry.js','geometry.wasm','bpmn.js']);
  const origin='http://127.0.0.1';
  await page.route(origin+'/**',async route=>{
    const file=new URL(route.request().url()).pathname.slice(1);
    if (!file) {
      return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><link rel=stylesheet href=/canvas.css><style>body{margin:0}#host{width:100vw;height:100vh}</style><div id=host></div>'});
    }
    if (!files.has(file)) return route.abort();
    const contentType=file.endsWith('.wasm')?'application/wasm':file.endsWith('.css')?'text/css':'text/javascript';
    return route.fulfill({contentType,body:await readFile(new URL('../web/'+file,import.meta.url))});
  });
  await page.goto(origin);
  await page.evaluate(async ()=>{
    const {Diagram}=await import('/canvas.js');
    const {notation}=await import('/bpmn.js');
    window.calls=[];
    const options={mode:'select',selection:null,visibility:{}};
    const datasets=[{id:'a',name:'Заявка',color:'#4876a5'},{id:'b',name:'Результат',color:'#438860'}];
    const nodes=[{},...notation.map(n=>({bpmnType:n.id}))].map((type,index)=>({
      ...type,id:type.bpmnType || 'legacy',x:(index%4)*310,y:Math.floor(index/4)*290,
      name:'Проверка',kind:'step',shape:'rect',inputs:['a','b'],outputs:['b'],color:'#596bc6',fill:'#ffffff',
    }));
    window.sample={id:'isolated',name:'Проверка символов',nodes,notes:[],sections:[],edges:[
      {id:'route',from:'start',to:'exclusive',fromPort:{side:'bottom',t:.3},toPort:{side:'left',t:.35},style:'orthogonal',data:['a'],width:2},
    ]};
    window.refresh=(opts={})=>{Object.assign(options,opts);diagram.render(sample,datasets,options);};
    window.diagram=new Diagram(document.querySelector('#host'),{
      change(edit){edit();refresh();},
      place(point){calls.push(['place',point]);}, connect(...args){calls.push(['connect',...args]);},
      select(...args){calls.push(['select',...args]);},edit(...args){calls.push(['edit',...args]);},
    });
    refresh();
  });
  assert.equal(await page.locator('.op-node').count(),13);
  assert.equal(await page.locator('.op-node [data-disclosure]').count(),26);
  const counts=await page.evaluate(()=>Object.fromEntries([...document.querySelectorAll('[data-bpmn-type]')].map(g=>[g.dataset.bpmnType,g.querySelector('.op-bpmn-symbol').querySelectorAll('path,rect,circle,ellipse').length])));
  assert.deepEqual(counts,{task:1,subprocess:3,start:1,intermediate:2,end:1,message:3,timer:3,exclusive:2,parallel:2,inclusive:2,eventBased:4,ellipse:1});
  const event=page.locator('.op-node[data-id=start]');
  const input=event.locator('[data-disclosure=inputs]');
  const output=event.locator('[data-disclosure=outputs]');
  const height=()=>page.evaluate(()=>diagram.boxes.get('start').h);
  const full=await height();
  await page.evaluate(()=>refresh({mode:'connect'}));
  await input.click();
  assert.equal(await input.getAttribute('aria-expanded'),'false');
  assert.equal(await output.getAttribute('aria-expanded'),'true');
  assert.equal(await height(),full-36);
  await output.focus(); await page.keyboard.press('Space');
  assert.equal(await height(),full-54);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.disclosure),'outputs');
  await page.keyboard.press('Enter');
  assert.equal(await height(),full-36);
  assert.deepEqual(await page.evaluate(()=>calls),[]);
  assert.equal(await event.locator('.op-data-value').count(),1);
  await page.locator('.op-node[data-id=legacy] [data-disclosure=outputs]').click();
  assert.equal(await page.evaluate(()=>sample.nodes[0].collapsedOutputs),true);
  const inspected=await page.evaluate(()=>{
    const {points,a,b}=diagram.routes[0], own=diagram.boxes.get('start'),other=diagram.boxes.get('exclusive');
    const normalized=(point,box)=>[(point.x-box.x)/box.w*2-1,(point.y-box.y)/box.h*2-1];
    const [sx,sy]=normalized(a,own.body),[dx,dy]=normalized(b,other.body);
    const panel=own.panel;
    const hit=points.some((b,i)=>{
      if (!i) return false; const a=points[i-1];
      return a.x===b.x ? a.x>panel.x && a.x<panel.x+panel.w && Math.max(a.y,b.y)>panel.y && Math.min(a.y,b.y)<panel.y+panel.h :
        a.y>panel.y && a.y<panel.y+panel.h && Math.max(a.x,b.x)>panel.x && Math.min(a.x,b.x)<panel.x+panel.w;
    });
    return {sRadius:Math.hypot(sx,sy),dRadius:Math.abs(dx)+Math.abs(dy),hit};
  });
  assert.ok(Math.abs(inspected.sRadius-1)<1e-8 && Math.abs(inspected.dRadius-1)<1e-8);
  assert.equal(inspected.hit,false);
  await page.evaluate(()=>diagram.beginConnection('start'));
  const target=await page.locator('.op-node[data-id=parallel] .op-card').boundingBox();
  await page.mouse.click(target.x+target.width/2,target.y+target.height/2);
  assert.deepEqual(await page.evaluate(()=>calls[0].slice(0,3)),['connect','start','parallel']);
  const before=await page.evaluate(()=>{
    refresh({mode:'select',trace:{nodes:new Set(['start','exclusive']),edges:new Set(['route'])}});
    return {...diagram.routes[0].a};
  });
  assert.equal(await event.evaluate(g=>g.classList.contains('op-traced')),true);
  assert.equal(await page.locator('.op-minimap ellipse').count(),6);
  const mark=await event.locator('.op-card').boundingBox();
  await page.mouse.move(mark.x+mark.width/2,mark.y+mark.height/2);
  await page.mouse.down();
  await page.mouse.move(mark.x+mark.width/2+22,mark.y+mark.height/2+13,{steps:4});
  await page.mouse.up();
  const after=await page.evaluate(()=>diagram.routes[0].a);
  assert.ok(after.x>before.x+5 && after.y>before.y+5);
  await page.evaluate(()=>refresh({selection:{kind:'edge',id:'route'}}));
  const handle=await page.locator('[data-end=to] circle:last-child').boundingBox();
  await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
  await page.mouse.down();
  await page.mouse.move(target.x+target.width*.82,target.y+target.height*.45,{steps:6});
  await page.mouse.up();
  assert.equal(await page.evaluate(()=>sample.edges[0].to),'parallel');
  const world=await page.evaluate(()=>{refresh({mode:'place'});return diagram.world({clientX:9,clientY:9});});
  await page.mouse.click(9,9);
  const placed=await page.evaluate(()=>calls.at(-1));
  assert.equal(placed[0],'place'); assert.deepEqual(placed[1],world);
  await page.evaluate(()=>diagram.preparePrint());
  assert.equal(await page.locator('.op-print [data-bpmn-type]').count(),12);
  assert.equal(await page.locator('.op-print [data-id=start] [data-disclosure=inputs]').getAttribute('aria-expanded'),'false');
  const condition='approved && total < 200 && total > 0';
  await page.evaluate(condition=>{
    const source=sample.nodes.find(n=>n.id==='task');
    sample.nodes=Array.from({length:8},(_,i)=>({...source,id:'n'+i,x:i%2*560,y:Math.floor(i/2)*270}));
    sample.edges=[
      {name:'Разрешено',data:[]},
      {name:'Отправить документы',condition,data:['a','b']},
      {data:['a']},
      {condition,data:[]},
    ].map((fields,i)=>({id:'transition'+i,from:'n'+i*2,to:'n'+(i*2+1),style:'orthogonal',...fields}));
    refresh({mode:'select',selection:null,trace:null});
  },condition);
  const label=(i,root='.op-diagram')=>page.locator(root+' .op-edge-label[data-id="transition'+i+'"]');
  assert.deepEqual(await label(0).locator('text').allTextContents(),['Разрешено']);
  assert.deepEqual(await label(1).locator('text').allTextContents(),['Отправить документы','Заявка +1']);
  assert.deepEqual(await label(2).locator('text').allTextContents(),['Заявка']);
  assert.equal(await label(3).count(),0);
  const title=await label(1).locator('title').textContent();
  for (const part of ['Отправить документы','Заявка','Результат',condition]) assert.ok(title.includes(part));
  assert.equal(await page.locator('.op-diagram .op-edge[data-id=transition1] title').textContent(),title);
  assert.ok((await page.locator('.op-diagram .op-edge[data-id=transition3] title').textContent()).includes(condition));
  await page.evaluate(()=>diagram.preparePrint());
  assert.deepEqual(await label(0,'.op-print').locator('text').allTextContents(),['Разрешено']);
  assert.deepEqual(await label(1,'.op-print').locator('text').allTextContents(),['Отправить документы','Заявка +1']);
  await page.evaluate(()=>{
    sample.nodes[1].x=sample.nodes[0].x+180;
    sample.edges[0].name='Подтвердить согласование';
    refresh();
  });
  assert.equal(await label(0).locator('line').count(),1);
  assert.equal(await label(0).locator('text').first().textContent(),'Подтвердить согласование');
  assert.deepEqual(errors,[]);
  console.log('12 BPMN symbols, legacy card disclosures, keyboard focus, preserved ports, panel avoidance, placement, connect and printable SVG passed.');
  console.log('BPMN sequence-flow captions, data-only arrows, literal conditions and printable captions passed.');
} finally {
  await browser.close();
}
