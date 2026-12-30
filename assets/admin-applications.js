(() => {
  'use strict';
  const testMode = new URLSearchParams(window.location.search).get('db') === 'test';
  const SCHOOL_TZ = 'Europe/Moscow';
  const DEMO_TEACHER_ID = 'd492122c-5d5b-41ad-aae9-e01c044fd77f';
  const DEMO_STUDENT_ID = '8cf3140a-7922-43db-9cc7-f5b2e99e2262';
  const isPaidPayment = payment => !!payment && ['active', 'expired'].includes(payment.status);
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  let feedbackTimer;
  const feedback = message => {
    const notice=$('feedback');
    notice.textContent=message;
    notice.classList.add('is-visible');
    clearTimeout(feedbackTimer);
    feedbackTimer=window.setTimeout(()=>notice.classList.remove('is-visible'),7000);
  };
  let supabase;
  const stateNames = {all:'Все',new:'Новые',working:'В работе',confirmed:'Подтверждено',review:'Нужен итог',done:'Итог зафиксирован',closed:'Отказ / отмена',archive:'Архив'};
  let leads = [], teachers = [], students = [], payments = [], filter = 'all', mode = 'list';
  let month = new Date(), day = new Intl.DateTimeFormat('sv-SE',{timeZone:SCHOOL_TZ}).format(new Date()); month.setDate(1);
  const tabs = [...$('view-tabs').querySelectorAll('button')], filters = [...$('status-tabs').querySelectorAll('button')];
  const book = $('form-schedule-lesson'), create = $('form-create-lead');
  const [applicant, teacherSelect, duration] = book.querySelectorAll('select'), dateInput = book.querySelector('input');
  const nameField=$('lead-field-5'),contactField=$('lead-field-7'),wishesField=$('lead-field-8'),goalField=$('lead-field-goal'),ageField=$('lead-field-age'),levelField=$('lead-field-6'),wishAt=$('lead-field-9');
  contactField.required = true;
  const el = (tag, text='', cls='') => { const n=document.createElement(tag); n.textContent=text; n.className=cls; return n; };
  const action = (label, fn, cls='') => { const b=el('button',label,'row-action '+cls); b.type='button'; b.dataset.yorkAction=cls?'quick-lime':'secondary'; b.onclick=fn; return b; };
  const toDateTime = value => value ? new Date(value) : null;
  function dateKey(date){return new Intl.DateTimeFormat('sv-SE',{timeZone:SCHOOL_TZ}).format(date)}
  function zonedToUtc(date,time,tz=SCHOOL_TZ){
    const [y,m,d]=date.split('-').map(Number),[h,min]=time.split(':').map(Number);
    const guess=Date.UTC(y,m-1,d,h,min);
    const parts=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(guess));
    const val=Object.fromEntries(parts.map(p=>[p.type,p.value]));
    return new Date(guess-(Date.UTC(+val.year,+val.month-1,+val.day,+val.hour,+val.minute)-guess));
  }
  function fmt(date){return date?new Intl.DateTimeFormat('ru-RU',{timeZone:SCHOOL_TZ,day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}).format(new Date(date))+' МСК':''}
  function localInput(value){if(!value)return '';const parts=new Intl.DateTimeFormat('en-CA',{timeZone:SCHOOL_TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(value)),p=Object.fromEntries(parts.map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`}
  function wishSlot(row){
    const first=Array.isArray(row.preferred_slots)?row.preferred_slots[0]:null;
    if(!first?.date)return '';
    const minute=Number(first.minute)===30?'30':'00'; return `${first.date}T${String(first.hour).padStart(2,'0')}:${minute}`;
  }
  function model(row,lesson){
    const linkedPayment=payments.find(p=>p.id===row.converted_payment_id);
    const linkedPurchase=Boolean(isPaidPayment(linkedPayment)&&row.converted_student_id&&linkedPayment.student_id===row.converted_student_id);
    const outcome=linkedPurchase?'Купил абонемент':(row.outcome_result||'');
    let state=row.archived?'archive':row.status==='new'?'new':row.status==='pending'?'working':row.status==='confirmed'?'confirmed':row.status==='completed'?(outcome==='Думает'||!outcome||(outcome==='Купил абонемент'&&!linkedPurchase)?'review':'done'):['cancelled','declined'].includes(row.status)?'closed':'review';
    const teacherId=row.assigned_teacher_id||lesson?.teacher_id||null,preferredTeacherId=row.preferred_teacher_id||null;
    const assignedTeacher=teachers.find(t=>t.id===teacherId),preferredTeacher=teachers.find(t=>t.id===preferredTeacherId);
    return {...row,id:row.id,name:row.full_name||'Без имени',info:[row.current_level,row.goal].filter(Boolean).join(' · ')||'Пробный урок',contact:row.contact_telegram||row.contact_phone||row.contact||'',teacherId,preferredTeacherId,teacher:assignedTeacher?.full_name||(preferredTeacher?'Пожелание: '+preferredTeacher.full_name:''),slot:row.confirmed_slot||lesson?.lesson_date||'',wishSlot:wishSlot(row),wish:row.preferred_time||row.comment||'',minutes:Number(lesson?.duration_minutes)||30,state,outcome,verifiedPurchase:linkedPurchase,outcomeReason:row.outcome_reason||'',outcomeNote:row.outcome_comment||'',noShowNoticeTiming:row.no_show_notice_timing||'',note:row.admin_comment||'',callLink:row.call_link||''};
  }
  async function load(){
    feedback('Подключаем заявки к CRM…');
    const who=await supabase.auth.getUser();
    if(who.error) throw who.error;
    if(!who.data.user) throw new Error('Сессия CRM не найдена. Войдите в админку на этом же домене.');
    const {data:adminProfile,error:profileError}=await supabase.from('profiles').select('full_name,role').eq('id',who.data.user.id).maybeSingle();
    if(profileError) throw profileError;
    if(!adminProfile||adminProfile.role!=='admin') throw new Error('Этот раздел доступен только администратору.');
    const [{data:teacherRows,error:teacherError},{data:studentRows,error:studentError},{data:requestRows,error:requestError},{data:paymentRows,error:paymentError}] = await Promise.all([
      supabase.from('profiles').select('id,full_name,role,meeting_url,backup_meeting_url').eq('role','teacher').order('full_name'),
      supabase.from('profiles').select('id,full_name,role,contact_telegram,contact_phone,contact_email,teacher_id').eq('role','student').order('full_name'),
      supabase.from('trial_requests').select('*').order('created_at',{ascending:false}),
      supabase.from('payments').select('id,student_id,status,amount,lessons_included,paid_at,created_at').order('created_at',{ascending:false})
    ]);
    const error=teacherError||studentError||requestError||paymentError;
    if(error) throw error;
    teachers=(teacherRows||[]).filter(row=>row.id!==DEMO_TEACHER_ID);
    students=(studentRows||[]).filter(row=>row.id!==DEMO_STUDENT_ID);
    payments=(paymentRows||[]).filter(row=>row.student_id!==DEMO_STUDENT_ID);
    const lessonIds=(requestRows||[]).map(r=>r.converted_lesson_id).filter(Boolean);let linkedLessons=[];
    if(lessonIds.length){const {data,error}=await supabase.from('lessons').select('id,teacher_id,lesson_date,duration_minutes,status,pay_despite_cancel').in('id',lessonIds);if(error)throw error;linkedLessons=data||[];}
    leads=(requestRows||[]).map(r=>model(r,linkedLessons.find(l=>l.id===r.converted_lesson_id)));
    $('badge-total').textContent=`${leads.filter(x=>x.state!=='archive').length} заявок · CRM`;
    const header=document.querySelector('#york-admin-header .text-right');
    if(header){header.querySelector('span:first-child').textContent=adminProfile.full_name||who.data.user.email;header.querySelector('span:last-child').textContent=who.data.user.email||'';}
    teacherSelect.replaceChildren(...teachers.map(t=>new Option(t.full_name,t.id)));
    render(); feedback('Данные синхронизированы с CRM.');
  }
  function dbStatus(state){return ({new:'new',working:'pending',confirmed:'confirmed',review:'completed',done:'completed'}[state]||'new')}
  async function change(row,state){
    const payload=state==='archive'?{archived:true}:state==='new'&&row.archived?{archived:false}:{status:dbStatus(state)};
    const {error}=await supabase.from('trial_requests').update(payload).eq('id',row.id);
    if(error){feedback('Не получилось изменить статус: '+error.message);return}
    try{await load()}catch(refreshError){feedback('Статус сохранён, но список не обновился: '+(refreshError.message||refreshError))}
  }
  function jump(control){control.scrollIntoView({block:'center'});control.focus({preventScroll:true})}
  function setBooking(row){applicant.value=row.id;teacherSelect.value=row.teacherId||row.preferredTeacherId||'';dateInput.value=localInput(row.slot)||row.wishSlot||'';if(row.minutes){const option=[...duration.options].find(o=>parseInt(o.value,10)===row.minutes);if(option)duration.value=option.value}jump(teacherSelect)}
  async function confirmBooking(row,teacherId){
    const raw=dateInput.value||row.wishSlot;
    if(!raw||!teacherId){feedback('Выберите преподавателя и время.');return false}
    const [d,t]=raw.split('T'),start=zonedToUtc(d,t),minutes=30;
    if(!['00','30'].includes(t.slice(3,5))){feedback('Выберите время с шагом 30 минут.');return false}
    if(start.getTime()<=Date.now()){feedback('Выберите время в будущем.');return false}
    const {data:freeSlot,error:availabilityError}=await supabase.from('teacher_availability').select('teacher_id').eq('teacher_id',teacherId).eq('slot_date',d).eq('hour',Number(t.slice(0,2))).limit(1).maybeSingle();
    if(availabilityError){feedback('Не удалось проверить доступность учителя: '+availabilityError.message);return false}
    if(!freeSlot){feedback('Этот час не отмечен учителем как свободный. Выберите его доступный слот или уточните время.');return false}
    const nextDay=new Date(d+'T12:00:00Z');nextDay.setUTCDate(nextDay.getUTCDate()+1);
    let q=supabase.from('lessons').select('id,lesson_date,duration_minutes,guest_name').eq('teacher_id',teacherId).gte('lesson_date',zonedToUtc(d,'00:00').toISOString()).lt('lesson_date',zonedToUtc(nextDay.toISOString().slice(0,10),'00:00').toISOString()).eq('status','upcoming');
    const {data:existing,error:readError}=await q;
    if(readError){feedback('Не удалось проверить расписание учителя: '+readError.message);return false}
    const conflict=(existing||[]).find(x=>{if(x.id===row.converted_lesson_id)return false;const otherStart=new Date(x.lesson_date).getTime(),otherEnd=otherStart+(Number(x.duration_minutes)||30)*60000;return start.getTime()<otherEnd&&otherStart<start.getTime()+minutes*60000});
    if(conflict){feedback(`У преподавателя уже есть урок в ${fmt(conflict.lesson_date)}. Выберите другое время.`);return false}
    const {error}=await supabase.rpc('admin_confirm_trial_slot',{p_trial_request_id:row.id,p_teacher_id:teacherId,p_lesson_start:start.toISOString()});
    if(error){feedback(error.code==='PGRST202'||error.message.includes('admin_confirm_trial_slot')?'Примените миграции migrations/20261129_trial_request_lesson_link.sql и migrations/20261129_trial_booking_atomic.sql. Ошибка: '+error.message:'Не получилось одновременно назначить пробный и связать его с заявкой: '+error.message);return false}
    let refreshWarning='';
    try{await load()}catch(refreshError){refreshWarning=' Список не обновился: '+(refreshError.message||refreshError)}
    if(testMode){feedback(`Пробный назначен на ${fmt(start)}. Тестовая CRM: Telegram не отправлялся.${refreshWarning}`);return true;}
    if(row.telegram_chat_id){
      const teacher=teachers.find(t=>t.id===teacherId),teacherName=esc(teacher?.full_name||'Преподаватель');
      const mainLink=teacher?.meeting_url?'\n🔗 Ссылка на урок: '+esc(teacher.meeting_url):'';
      const backupLink=teacher?.backup_meeting_url?'\nЗапасная ссылка: '+esc(teacher.backup_meeting_url):'';
      const mskTime=new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',timeZone:SCHOOL_TZ}).format(start);
      const {error:notifyError}=await supabase.rpc('admin_tg_send',{msg:`📅 <b>У вас пробный урок в YORK!</b>\n\n🕐 Время: <b>${mskTime} (МСК)</b>\n🧑‍🏫 Преподаватель: ${teacherName}${mainLink}${backupLink}\n\nПробный урок длится 30 минут.`,target_chat_id:row.telegram_chat_id});
      if(notifyError){feedback(`Пробный назначен, но Telegram-уведомление не отправлено: ${notifyError.message}${refreshWarning}`);return true}
      feedback(`Пробный на 30 минут назначен на ${fmt(start)}. Урок добавлен в расписание, запрос уведомления передан Telegram.${refreshWarning}`);return true;
    }
    feedback(`Пробный на 30 минут назначен на ${fmt(start)}. Урок добавлен в расписание. У ученика нет подключённого Telegram — свяжитесь с ним вручную.${refreshWarning}`);return true;
  }
  function note(row){const d=$('note');d.querySelector('p').textContent=row.name;d.querySelector('textarea').value=row.note;d.showModal();d.querySelector('form').onsubmit=async e=>{e.preventDefault();const text=d.querySelector('textarea').value.trim();const {error}=await supabase.from('trial_requests').update({admin_comment:text||null}).eq('id',row.id);if(error){feedback('Заметка не сохранена: '+error.message);return}d.close();await load();feedback('Заметка сохранена в CRM.')}}
  const outcomeText={attended_purchased:'Купил абонемент',attended_waiting:'Думает',attended_declined:'Не подошло',no_show:'Не пришёл'};
  function updateReason(){const f=$('outcome-form'),kind=f.elements.outcome.value,reasons={attended_waiting:['Не ответил после урока','Обсуждает с родителями','Попросил время подумать','Другое'],attended_declined:['Не подошло расписание','Не подошёл формат','Не подошёл преподаватель','Стоимость','Другое'],no_show:['Не смог связаться','Забыл / перепутал время','Попросил перенести','Другое']},list=reasons[kind]||[],wrap=$('outcome-reason-wrap'),select=f.elements.reason,notice=$('no-show-notice-wrap'),radios=[...f.querySelectorAll('[name="no_show_notice_timing"]')];wrap.hidden=!list.length;select.required=list.length>0;select.replaceChildren(new Option('Выберите причину…',''),...list.map(x=>new Option(x,x)));notice.hidden=kind!=='no_show';radios.forEach(r=>r.required=kind==='no_show');if(kind!=='no_show')radios.forEach(r=>r.checked=false)}
  function openOutcome(row){const d=$('outcome-dialog'),f=$('outcome-form');f.elements.outcome.value=Object.keys(outcomeText).find(k=>outcomeText[k]===row.outcome)||'';f.elements.note.value=row.outcomeNote;f.elements.reason.value='';f.querySelectorAll('[name="no_show_notice_timing"]').forEach(r=>r.checked=r.value===row.noShowNoticeTiming);$('outcome-summary').textContent=row.name+' · '+(row.teacher||'Учитель не назначен')+(row.slot?' · '+fmt(row.slot):'');updateReason();f.elements.reason.value=row.outcomeReason;f.elements.outcome.onchange=updateReason;f.onsubmit=async e=>{e.preventDefault();const kind=f.elements.outcome.value,reason=f.elements.reason.value,noticeTiming=f.elements.no_show_notice_timing.value;if(kind!=='attended_purchased'&&!reason){feedback('Выберите причину.');return}if(kind==='no_show'&&!noticeTiming){feedback('Укажите, когда ученик предупредил. Это определяет выплату учителю.');return}const attended=kind!=='no_show';const payload={p_trial_request_id:row.id,p_attended:attended,p_outcome_result:outcomeText[kind],p_outcome_reason:reason||null,p_outcome_comment:f.elements.note.value.trim()||null,p_no_show_notice_timing:kind==='no_show'?noticeTiming:null};const {data:lessonLinked,error}=await supabase.rpc('admin_record_trial_outcome',payload);if(error){feedback(error.message.includes('admin_record_trial_outcome')||error.code==='PGRST202'?'Примените миграции migrations/20261129_trial_request_absence_notice.sql и migrations/20261129_trial_outcome_atomic.sql. Ошибка: '+error.message:'Не получилось сохранить итог и статус выплаты: '+error.message);return}d.close();await load();const payoutNote=kind==='no_show'?(lessonLinked?(noticeTiming==='under_24h_or_none'?' Учителю начислится 30 минут по его ставке SOLO.':' Урок отменён без выплаты.'):' К заявке не привязан урок: выплату не обновили.') :'';feedback('Итог пробного сохранён в CRM.'+payoutNote+(kind==='attended_purchased'?' Теперь свяжите оплаченный абонемент, чтобы конверсия учителя учитывалась по фактической оплате.':''));};d.showModal()}
  function linkPurchase(row){
    if(!row.converted_lesson_id||!row.assigned_teacher_id){feedback('Сначала подтвердите пробный урок с назначенным преподавателем, чтобы связать покупку именно с его результатом.');return}
    const dialog=document.createElement('dialog');dialog.className='w-[min(560px,94vw)]';dialog.innerHTML=`<form class="space-y-4"><h2 class="text-[20px]">Связать покупку с заявкой</h2><p class="text-[13px] text-neutral-600">Выберите ученика и уже созданный абонемент. Связь по ID попадёт в статистику именно этого преподавателя.</p><label>Ученик<select name="student" required class="w-full mt-1.5 px-3 py-2.5 rounded-xl border bg-white">${students.map(s=>`<option value="${esc(s.id)}">${esc(s.full_name)}</option>`).join('')}</select></label><label>Оплаченный абонемент<select name="payment" required class="w-full mt-1.5 px-3 py-2.5 rounded-xl border bg-white"></select></label><div class="flex justify-end gap-2"><button type="button" class="row-action" data-york-action="secondary">Отмена</button><button type="submit" class="row-action" data-york-action="ink">Связать оплату</button></div></form>`;
    document.body.append(dialog);const form=dialog.querySelector('form'),student=form.elements.student,payment=form.elements.payment;
    if(row.converted_student_id&&students.some(item=>item.id===row.converted_student_id))student.value=row.converted_student_id;
    function fill(){const rows=payments.filter(p=>p.student_id===student.value&&isPaidPayment(p)&&!leads.some(lead=>lead.id!==row.id&&lead.converted_payment_id===p.id));payment.replaceChildren(...rows.map(p=>new Option(`${p.lessons_included||'?'} занятий · ${Number(p.amount||0).toLocaleString('ru-RU')} ₽ · ${p.paid_at||''}`,p.id)));form.querySelector('button[type=submit]').disabled=!rows.length;if(!rows.length)payment.add(new Option('Нет свободных оплаченных абонементов',''));}
    student.onchange=fill;
    fill();
    form.querySelector('[type=button]').onclick=()=>dialog.close();
    form.onsubmit=async e=>{
      e.preventDefault();
      const paymentId=payment.value,studentId=student.value;
      if(!paymentId)return;
      const button=form.querySelector('[type=submit]');
      button.disabled=true;
      let error;
      try{
        ({error}=await supabase.rpc('admin_link_trial_payment',{
          p_trial_request_id:row.id,p_student_id:studentId,p_payment_id:paymentId
        }));
      }catch(requestError){
        button.disabled=false;
        feedback('Не удалось выполнить запрос связи оплаты: '+(requestError.message||requestError));
        return;
      }
      if(error){
        button.disabled=false;
        feedback(error.code==='PGRST202'||error.message.includes('admin_link_trial_payment')
          ?'Для безопасной связи оплаты примените миграции migrations/20261126_trial_request_conversion_links.sql и migrations/20261202_trial_purchase_link_atomic.sql. Ошибка: '+error.message
          :error.code==='23505'
            ?'Этот абонемент уже связан с другой заявкой. Обновите список и выберите другую оплату.'
            :'Не получилось связать оплату с заявкой: '+error.message);
        return;
      }
      dialog.close();
      try{await load();feedback('Оплаченный абонемент связан с заявкой по ID. Конверсия учтена за назначенным преподавателем.');}
      catch(refreshError){feedback('Связь оплаты сохранена, но список не обновился: '+(refreshError.message||refreshError));}
    };
    dialog.showModal();
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  }
  function row(item){
    const tr=el('tr'),person=el('div','','person'),base=item.name.split(',')[0],initials=base.split(/\s+/).slice(0,2).map(x=>x[0]).join('');person.append(el('span',initials,'avatar tone0'));
    const copy=el('div');copy.append(el('strong',base,'york-person-name'),document.createTextNode(item.name.slice(base.length)),el('small',item.info));person.append(copy);tr.insertCell().append(person);
    const status=el('td');let statusText=item.outcome==='Купил абонемент'&&!item.verifiedPurchase?'Покупка не подтверждена':item.outcome||({new:'Новая заявка',working:'В работе',confirmed:'Пробный назначен',review:'Ждём решение',done:'Итог зафиксирован',closed:item.status==='cancelled'?'Отменена':'Отклонена',archive:'В архиве'}[item.state]);status.append(el('span',statusText,'tag '+(item.outcome==='Купил абонемент'&&!item.verifiedPurchase?'review':item.state)));if(item.outcomeReason)status.append(el('small','Причина: '+item.outcomeReason));if(item.outcome==='Не пришёл'){const noticeText=!item.noShowNoticeTiming?'Срок предупреждения не зафиксирован · нужна проверка':!item.converted_lesson_id?'Срок выбран, но урок не связан · выплата не рассчитана':item.noShowNoticeTiming==='under_24h_or_none'?'Неявка оплачивается · 30 мин SOLO':'Предупредил за 24+ ч · без выплаты';status.append(el('small',noticeText))}if(item.outcome==='Купил абонемент'&&!item.verifiedPurchase)status.append(el('small','Свяжите с оплаченным абонементом этого ученика, чтобы учесть в конверсии.'));if(item.outcomeNote)status.append(el('small',item.outcomeNote));tr.append(status);
    const t=tr.insertCell();t.append(item.teacher?el('span',item.teacher):el('span','Не назначен'));
    const time=tr.insertCell();time.append(el('span',item.slot?fmt(item.slot):item.wish||'Слот согласовывается'));if(item.wishSlot&&!item.slot)time.append(el('small','Желаемое: '+fmt(wishSlotAsDate(item.wishSlot))));if(item.slot)time.append(el('small',(item.minutes||30)+' мин'));
    const c=tr.insertCell();if(item.contact){const value=item.contact.trim(),handle=value.replace(/^@/,''),tg=/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(handle),phone=value.replace(/[^\d+]/g,'');if(tg){const a=el('a','Написать в TG','row-action');a.href='https://t.me/'+handle;a.target='_blank';a.rel='noopener';c.append(a,el('small','@'+handle))}else if(phone.replace(/\D/g,'').length>=7){const a=el('a',value,'row-action');a.href='tel:'+phone;c.append(a)}else c.textContent=value}else c.textContent='Нет контакта';
    const controls=el('div','','actions');
    if(['new','working'].includes(item.state)&&item.wishSlot)controls.append(action('Подтвердить время',()=>openBooking(item),'lime'));
    if(['new','working','confirmed'].includes(item.state))controls.append(action(item.slot?'Изменить слот':'Назначить урок',()=>setBooking(item)));
    if(item.state==='new')controls.append(action('В работу',()=>change(item,'working')));
    const canRecordOutcome=['review','done'].includes(item.state)||(item.state==='confirmed'&&item.slot&&new Date(item.slot).getTime()<=Date.now());
    if(canRecordOutcome)controls.append(action(item.outcome?'Изменить итог':'Итог пробного',()=>openOutcome(item),item.state==='review'?'lime':''));
    if(item.outcome==='Купил абонемент'&&!item.verifiedPurchase) controls.append(action('Связать оплату',()=>linkPurchase(item),'lime'));
    if(item.converted_payment_id&&item.verifiedPurchase){const linked=payments.find(payment=>payment.id===item.converted_payment_id);controls.append(action('Оплата связана',()=>feedback(`Связанный абонемент: ${Number(linked.amount||0).toLocaleString('ru-RU')} ₽ · ${linked.lessons_included||'?'} занятий.`),''))}
    const noteButton=action(item.note?'Заметка':'Добавить заметку',()=>note(item));
    if(item.note){noteButton.classList.add('has-note');noteButton.title='Заметка сохранена';noteButton.setAttribute('aria-label','Открыть сохранённую заметку')}
    controls.append(noteButton);
    controls.append(action(item.state==='archive'?'Восстановить':'В архив',()=>change(item,item.state==='archive'?'new':'archive')));
    tr.insertCell().append(controls);return tr;
  }
  function wishSlotAsDate(value){return zonedToUtc(value.slice(0,10),value.slice(11,16))}
  async function openBooking(item){setBooking(item);const candidateTeacher=item.teacherId||item.preferredTeacherId;if(item.wishSlot&&candidateTeacher&&await confirmBooking(item,candidateTeacher))return;if(item.wishSlot){const dialog=$('confirm-slot-dialog'),form=$('confirm-slot-form'),select=form.elements.teacher;select.replaceChildren(...teachers.map(t=>new Option(t.full_name,t.id)));select.value=candidateTeacher||'';$('confirm-slot-summary').textContent=item.name+' · '+fmt(wishSlotAsDate(item.wishSlot));form.onsubmit=async e=>{e.preventDefault();if(await confirmBooking(item,select.value))dialog.close()};dialog.showModal();}else jump(teacherSelect)}
  function renderAgenda(panel,items){if(!items.length)panel.append(el('p','Пробных уроков нет.','blank'));for(const x of items)panel.append(el('p',fmt(x.slot)+' · '+x.name+' · '+x.teacher,'agenda-line'))}
  function calendar(panel,items){
    const card=el('section','','mini-calendar'),year=month.getFullYear(),idx=month.getMonth(),today=dateKey(new Date());card.setAttribute('aria-label','Календарь пробных уроков');
    const head=el('div','','cal-head'),nav=el('div','','cal-month');const move=(delta)=>{month=new Date(year,idx+delta,1);render()};nav.append(action('‹',()=>move(-1)),el('strong',month.toLocaleDateString('ru-RU',{month:'long',year:'numeric'})),action('›',()=>move(1)));head.append(nav,action('Сегодня',()=>{month=new Date();month.setDate(1);day=today;render()}));const grid=el('div','','cal-grid');for(const w of ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'])grid.append(el('span',w,'cal-weekday'));const offset=(new Date(year,idx,1).getDay()+6)%7,days=new Date(year,idx+1,0).getDate();for(let i=0;i<Math.ceil((offset+days)/7)*7;i++){const dt=new Date(year,idx,i-offset+1),key=dateKey(zonedToUtc(`${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')}`,'12:00')),btn=el('button',String(dt.getDate()),'cal-day');btn.type='button';btn.classList.toggle('outside',dt.getMonth()!==idx);btn.setAttribute('aria-pressed',String(day===key));if(today===key)btn.setAttribute('aria-current','date');const matches=items.filter(x=>dateKey(new Date(x.slot))===key);if(matches.length)btn.append(el('span',matches.length+' пробн.','cal-event'));btn.onclick=()=>{day=key;render()};grid.append(btn)}card.append(head,grid,el('h3',new Date(day+'T12:00').toLocaleDateString('ru-RU',{day:'numeric',month:'long'})));renderAgenda(card,items.filter(x=>dateKey(new Date(x.slot))===day));panel.append(card);
  }
  function render(){
    const active=leads.filter(x=>x.state!=='archive'),counts=key=>key==='all'?active.length:leads.filter(x=>x.state===key).length;
    $('k-total').textContent=String(active.length);$('k-new').textContent='Новых заявок: '+counts('new');$('k-work').textContent=counts('working')+' заявки';
    const completed=active.filter(x=>x.attended===true),converted=active.filter(x=>x.attended===true&&x.verifiedPurchase&&payments.some(p=>p.id===x.converted_payment_id&&p.student_id===x.converted_student_id&&isPaidPayment(p))).length,waiting=active.filter(x=>x.outcome==='Думает').length,declined=active.filter(x=>x.outcome==='Не подошло').length,noShow=active.filter(x=>x.attended===false).length;
    const conversionComplete=completed.length>0&&completed.every(x=>x.outcome==='Не подошло'||(x.outcome==='Купил абонемент'&&x.verifiedPurchase));
    $('k-conversion').textContent=conversionComplete?Math.round(converted*100/completed.length)+'%':'—';$('k-conversion-detail').textContent=`${converted} оплачено · ${waiting} думают · ${declined} отказались · ${noShow} не пришли${conversionComplete?'':' · нужны итоги или связи с оплатой'}`;
    filters.forEach((b,i)=>{const key=Object.keys(stateNames)[i];if(!key)return;b.textContent=stateNames[key]+' ('+counts(key)+')';b.setAttribute('aria-pressed',String(filter===key))});
    const query=$('lead-search').value.trim().toLocaleLowerCase('ru'),list=filter==='all'?active:leads.filter(x=>x.state===filter),visible=list.filter(x=>(x.name+' '+x.info+' '+x.teacher+' '+x.contact).toLocaleLowerCase('ru').includes(query));
    const previous=applicant.value;applicant.replaceChildren(...active.filter(x=>['new','working','confirmed'].includes(x.state)).map(x=>new Option(x.name+' · '+x.info,x.id)));if([...applicant.options].some(o=>o.value===previous))applicant.value=previous;book.querySelector('button[type=submit]').disabled=!applicant.options.length;
    const body=$('lead-rows');body.replaceChildren(...visible.map(row));if(!visible.length){const cell=body.insertRow().insertCell();cell.colSpan=6;cell.textContent='Заявок с таким статусом пока нет.'}
    $('list-panel').hidden=mode!=='list';const panel=$('other-panel');panel.replaceChildren();panel.hidden=mode==='list';const slots=visible.filter(x=>x.slot).sort((a,b)=>a.slot.localeCompare(b.slot));if(mode==='calendar')calendar(panel,slots);
    tabs.forEach((b,i)=>b.setAttribute('aria-pressed',String(mode===['list','calendar'][i])));
  }
  function setMode(next){mode=next;render()}
  tabs.forEach((b,i)=>b.onclick=()=>setMode(['list','calendar'][i]));
  filters.forEach((b,i)=>b.onclick=()=>{filter=Object.keys(stateNames)[i]||'all';render()});
  $('show-create').onclick=()=>jump(nameField);$('lead-search').oninput=render;
  create.onsubmit=async e=>{e.preventDefault();const name=nameField.value.trim(),contact=contactField.value.trim();if(!name)return;if(!contact){feedback('Укажите Telegram или телефон, чтобы можно было связаться.');contactField.focus();return}const isTg=/^@?[A-Za-z][A-Za-z0-9_]{4,31}$/.test(contact);if(!isTg&&contact.replace(/\D/g,'').length<7){feedback('Введите корректный Telegram username или номер телефона.');contactField.focus();return}const slot=wishAt.value?{date:wishAt.value.slice(0,10),hour:Number(wishAt.value.slice(11,13)),minute:Number(wishAt.value.slice(14,16))}:null;const payload={full_name:name,age:ageField.value?Number(ageField.value):null,current_level:levelField.value==='Не знаю'?null:levelField.value,goal:goalField.value.trim()||null,preferred_time:wishesField.value.trim()||null,contact,contact_telegram:isTg?contact.replace(/^@/,''):null,contact_phone:!isTg?contact:null,preferred_slots:slot?[slot]:null,preferred_timezone:SCHOOL_TZ,source:'Добавлена администратором',status:'new'};const {error}=await supabase.from('trial_requests').insert(payload);if(error){feedback('Заявка не добавлена: '+error.message);return}create.reset();filter='all';mode='list';await load();feedback('Заявка сохранена в CRM.');};
  book.onsubmit=async e=>{e.preventDefault();const item=leads.find(x=>x.id===applicant.value);if(!item)return;await confirmBooking(item,teacherSelect.value)};
  const sessionHint=document.createElement('div');sessionHint.id='crm-session-hint';sessionHint.className='mx-4 mb-4 rounded-2xl bg-white border border-neutral-200 px-4 py-3 text-[13px] text-neutral-600';sessionHint.hidden=true;document.querySelector('main').prepend(sessionHint);
  let authorized=false,refreshing=false;
  const setLocked=locked=>document.querySelectorAll('main input,main select,main textarea,main button').forEach(control=>{control.disabled=locked});
  setLocked(true);
  (async () => {
    sessionHint.hidden = false;
    sessionHint.textContent = testMode ? 'Подключаем тестовую CRM…' : 'Подключаем рабочую CRM…';
    try {
      const session = await window.YORK_ADMIN_SESSION.requireAdmin();
      supabase = session.client;
      await load();
      setLocked(false);
      render();
      authorized = true;
      sessionHint.textContent = testMode ? 'Тестовая CRM · Telegram отключён' : 'Рабочая CRM';
    } catch (error) {
      setLocked(true);
      sessionHint.textContent = 'Не удалось подключить CRM: ' + (error.message || error);
      feedback('Проверьте сессию и соединение.');
    }
  })();
  window.addEventListener('focus',async()=>{if(!authorized||refreshing)return;refreshing=true;try{await load()}catch(err){feedback('Не удалось обновить данные CRM: '+(err.message||err))}finally{refreshing=false}});
})();
