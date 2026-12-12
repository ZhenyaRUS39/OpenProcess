import {button,esc,options,plural} from './ui.js';

const statuses={done:'Завершено',returned:'Возврат',rejected:'Отклонено'};
const when=t=>new Date(t).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'});
const minutes=(a,b)=>Math.round((Date.parse(b)-Date.parse(a))/60000);
const duration=n=>n>=60 ? Math.floor(n/60)+' ч '+n%60+' мин' : n+' мин';
const localNow=()=>{const d=new Date();return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);};

export function showEvents({project,forms,visit,change}, key='', block='') {
  const nodes=project.processes.flatMap(p=>p.nodes.map(n=>({id:n.id,name:p.name+' / '+n.name,label:n.name,processId:p.id})));
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const events=[...(project.events||[])].sort((a,b)=>Date.parse(a.arrived)-Date.parse(b.arrived));
  const keys=[...new Set(events.map(e=>e.caseId))].map(id=>({id,name:id}));
  function add() {
    const time=localNow();
    forms.modal('Записать посещение блока',`
      <div class="form-grid">
      <label class="field">Документ или экземпляр<input required maxlength="180" name="caseId" value="${esc(key)}"></label>
      <label class="field">Версия входа<input required maxlength="180" name="inputVersion"></label></div>
      <label class="field">Блок<select name="nodeId" required>${options(nodes,block,'Выберите блок')}</select></label>
      <div class="form-grid">
      ${[['arrived','Поступление'],['started','Начало обработки'],['finished','Завершение']].map(([id,label])=>
      `<label class="field">${label}<input required name="${id}" type="datetime-local" value="${time}"></label>`).join('')}
      <label class="field">Результат<select name="status">${options(Object.entries(statuses).map(([id,name])=>({id,name})),'done')}</select></label>
      </div><label class="field">Что произошло<input name="note" maxlength="500" required></label>
      <small class="muted">Время указано в местном часовом поясе. Повторное посещение запишите отдельным событием.</small>`,
      form=>{
        const item=Object.fromEntries(new FormData(form));
        for(const k of ['caseId','inputVersion','note']) {
          item[k]=item[k].trim();
          if(!item[k]) throw Error('Укажите документ, версию и описание результата.');
        }
        for(const k of ['arrived','started','finished']) item[k]=new Date(item[k]).toISOString();
        if(item.started<item.arrived || item.finished<item.started) throw Error('Проверьте порядок времени поступления, обработки и завершения.');
        item.nodeName=byId.get(item.nodeId).label;
        const next=[...events,item];
        if(new Blob([JSON.stringify({...project,events:next})]).size>4*1024*1024-128) throw Error('Модель превысит 4 МиБ.');
        change(()=>{project.events=next;});
        showEvents({project,forms,visit,change},item.caseId);
      },{wide:true,save:'Записать',kicker:'Журнал событий'});
  }
  forms.modal('Журнал событий',`
    <p class="field-note">Здесь показаны зарегистрированные посещения. Связи модели сами по себе не подтверждают прохождение документа.</p>
    <div class="form-grid">
      <label class="field">Документ<select id="eventCase">${options(keys,key,'Все документы')}</select></label>
      <label class="field">Операция<select id="eventBlock">${options(nodes,block,'Все блоки')}</select></label>
    </div><div id="eventResults"></div>`,null,{wide:true,kicker:project.name,
    foot:button('close-dialog','Закрыть','x','flat')+button('new-event','Добавить событие','plus','primary'),
    onReady(form) {
      const results=form.querySelector('#eventResults'), pick=form.querySelector('#eventCase'), filter=form.querySelector('#eventBlock');
      const draw=()=>{
        key=pick.value; block=filter.value;
        const selected=events.filter(e=>(!key || e.caseId===key) && (!block || e.nodeId===block));
        if(!selected.length) {
          results.innerHTML='<div class="notice">Нет событий для этой выборки. Время ожидания и число возвратов неизвестны.</div>';
          return;
        }
        const groups=new Map();
        for(const e of selected) {
          if(!groups.has(e.nodeId)) groups.set(e.nodeId,{count:0,wait:0,work:0,returns:0,rejected:0,label:byId.get(e.nodeId)?.label || e.nodeName || e.nodeId});
          const g=groups.get(e.nodeId);
          g.count++; g.wait+=minutes(e.arrived,e.started); g.work+=minutes(e.started,e.finished);
          g.returns+=Number(e.status==='returned');
          g.rejected+=Number(e.status==='rejected');
        }
        const sorted=[...groups].sort(([,a],[,b])=>b.wait-a.wait);
        const max=Math.max(1,...sorted.map(([,g])=>g.wait+g.work));
        const last=selected.reduce((v,e)=>Math.max(v,Date.parse(e.finished)),0);
        results.innerHTML=`<div class="event-stats">${plural(selected.length,['посещение','посещения','посещений'])} · ${when(selected[0].arrived)} — ${when(last)}</div>
          <div class="op-table"><table><thead><tr><th>Операция</th><th>Визиты</th><th>Ожидание</th><th>Работа</th><th>Возвраты</th><th>Отклонено</th></tr></thead>
          <tbody>${sorted.map(([id,g])=>`<tr><td><button type="button" data-focus="${esc(id)}">${esc(g.label)}</button><div class="duration"><i style="width:${g.wait/max*100}%"></i><i style="width:${g.work/max*100}%"></i></div></td><td>${g.count}</td><td>${duration(g.wait)}</td><td>${duration(g.work)}</td><td>${g.returns}</td><td>${Math.round(100*g.rejected/g.count)}%</td></tr>`).join('')}</tbody></table></div>
          <p class="field-note">Сумма за период. Оранжевый — ожидание, синий — обработка. Нажмите на операцию для расшифровки.</p>
          <ol class="event-log">${selected.map(e=>`<li><div><small>${esc(e.caseId)} · ${esc(e.inputVersion)} ${e.demo?' · учебная запись':''}</small><br>
            <button type="button" data-event-node="${esc(e.nodeId)}" ${byId.has(e.nodeId)?'':'disabled'}>${esc(byId.get(e.nodeId)?.label || e.nodeName || e.nodeId)}</button>
            <b class="event-${esc(e.status)}">${esc(statuses[e.status])}</b><p>${esc(e.note)}</p>
            <small>Поступил ${when(e.arrived)} · Начало ${when(e.started)} · Конец ${when(e.finished)}</small></div></li>`).join('')}</ol>`;
      };
      pick.onchange=filter.onchange=draw;
      results.onclick=e=>{
        const btn=e.target.closest('button');
        if(!btn) return;
        if(btn.dataset.focus) { filter.value=btn.dataset.focus; draw(); }
        if(btn.dataset.eventNode) {
          const n=byId.get(btn.dataset.eventNode);
          form.closest('dialog').close();
          visit(n.processId,n.id);
        }
      };
      form.querySelector('[data-action="new-event"]').onclick=add;
      draw();
    }
  });
}
