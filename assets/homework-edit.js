function homeworkPencil(h) {
  if(h.status !== 'assigned') return '';
  return `<button type="button" data-edit-hw="${attrEsc(h.id)}" aria-label="Изменить задание" title="Изменить задание" style="flex:none;display:grid;place-items:center;background:white;color:#52585e;border:1px solid #e2e4df;border-radius:50%;width:36px;height:36px;cursor:pointer"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l4 4M3 21l4.8-1.2L21 6.6a2 2 0 0 0 0-2.8l-.8-.8a2 2 0 0 0-2.8 0L4.2 16.2 3 21Z"/></svg></button>`;
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-edit-hw]');
  if (!button) return;
  const h = window.__myHomeworkList.find(row => String(row.id) === button.dataset.editHw);
  if (!h || h.status !== 'assigned') return;
  const dialog = document.createElement('dialog');
  dialog.id = 'editAssignment';
  dialog.setAttribute('aria-labelledby','editAssignmentTitle');
  dialog.innerHTML = `<style>
    #editAssignment{width:min(540px,94vw);max-height:92dvh;margin:auto;background:white;color:#191919;border:0;border-radius:24px;padding:24px;box-sizing:border-box;overflow:auto;font:14px 'Golos Text',Arial,sans-serif}
    #editAssignment::backdrop{background:#17192055;backdrop-filter:blur(6px)}
    #editAssignment form,#editAssignment label{display:grid;gap:14px;min-width:0}
    #editAssignment label{gap:6px;font-weight:600;font-size:13px}
    #editAssignment input,#editAssignment textarea{font:400 16px/1.4 'Golos Text',Arial,sans-serif;box-sizing:border-box;width:100%;min-width:0;border:1px solid #dedfd9;color:inherit;background:white;padding:10px 12px;border-radius:12px;resize:vertical}
    #editAssignment button{font:600 13px 'Golos Text',Arial,sans-serif;cursor:pointer;background:white;border:1px solid #eee;border-radius:24px;padding:12px 16px}
    #editAssignment button[type=submit]{background:#191919;color:white;border:none}
  </style><form>
    <strong id="editAssignmentTitle" style="font:700 18px Unbounded,Arial">Изменить задание</strong>
    <div style="color:#686961"></div>
    <label>Название<input name="title" required></label>
    <label>Условие<textarea name="description" rows="4"></textarea></label>
    <label>Срок сдачи<input type="date" name="due_date"></label>
    <label>Ссылки на материалы · по одной в строке<textarea name="attachment_file_url" rows="2"></textarea></label>
    <span role="alert" style="color:#a32c18"></span>
    <footer style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap"><button type="button">Отмена</button><button type="submit">Сохранить изменения</button></footer>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form'), save = form.querySelector('[type=submit]');
  form.querySelector('div').textContent = hwStudentName(h) + ' · Только для этого ученика';
  const fields = ['title','description','due_date','attachment_file_url'];
  fields.forEach(key => form.elements[key].value = h[key] || '');
  form.querySelector('button').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.oncancel = e => { if(save.disabled) e.preventDefault(); };
  dialog.showModal();
  form.onsubmit = async e => {
    e.preventDefault();
    if(save.disabled) return;
    const changes = {};
    const alert = form.querySelector('[role=alert]');
    for(const key of fields){
      const value = form.elements[key].value.trim();
      if(value !== String(h[key] || '').trim()) changes[key] = value || null;
    }
    if(!form.elements.title.value.trim()) return alert.textContent = 'Введите название.';
    if(changes.attachment_file_url && changes.attachment_file_url.split('\n').some(line => !URL.canParse(line.trim()) || !/^https?:\/\//i.test(line.trim())))
      return alert.textContent = 'Проверьте ссылки. Каждая должна начинаться с https:// или http://.';
    if(!Object.keys(changes).length) return dialog.close();
    form.inert = save.disabled = true;
    try {
      let query = supabase.from('homework').update(changes).eq('id',h.id).eq('teacher_id',currentUser.id).eq('student_id',h.student_id).eq('status','assigned');
      query = h.assignment_edited_at ? query.eq('assignment_edited_at',h.assignment_edited_at) : query.is('assignment_edited_at',null);
      const {data,error} = await query.select('id,assignment_edited_at').maybeSingle();
      if(error) throw error;
      if(!data) return alert.textContent = 'Задание уже изменено или сдано. Обновите страницу.';
      Object.assign(h, changes, data);
      dialog.close();
      renderHomework();
    } catch(error) {
      alert.textContent = 'Не удалось сохранить изменения. Обновите страницу и проверьте задание.';
    } finally { form.inert = save.disabled = false; }
  };
});
