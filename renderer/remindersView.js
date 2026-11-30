// Reminders UI: the orange bar at the top of Play and the editor shown in Create.
// Logic lives in src/reminders.js (window.Reminders).
function remTimeName(id) { const cp = (campaign.checkpoints || []).find((c) => c.id === id); return cp ? cp.label : ''; }
function remModuleName(id) { const m = (campaign.contentModules || []).find((x) => x.id === id); return m ? m.name : ''; }
function remOwnerName(id) { const e = campaign.entities[id]; return e ? e.name : ''; }
const REM_NAMES = { time: remTimeName, module: remModuleName, owner: remOwnerName };

function remOrderOf(timeId) {
  const cp = window.Query.sortedCheckpoints(campaign).find((c) => c.id === timeId);
  return cp ? cp.order : null;
}

// Paint the bar: a small orange pill floating over the campaign-selector row, centred.
// Clicking it unfolds the text as a panel over the UI (it does not push anything down).
function renderReminderBar() {
  const el = document.getElementById('reminder-bar');
  if (!el) return;
  const list = ui.mode === 'play' ? window.Reminders.active(campaign) : [];
  if (!list.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
  el.style.display = 'flex';
  placeReminderBar();
  el.innerHTML = list.map((r) => {
    const open = (ui.remOpen || []).includes(r.id);
    return `<div class="rem-bar ${open ? 'rem-open' : 'rem-closed'}">
      <button class="rem-head" title="${esc(r.title || 'Reminder')}" onclick="window.app.remToggle('${r.id}')">${icon('bell')} <span class="rem-title">${esc(r.title || 'Reminder')}</span> ${icon(open ? 'chevronDown' : 'chevronRight')}</button>
      ${open ? `<div class="rem-pop"><div class="rem-body">${r.text ? rich(r.text) : '<span class="hint">(no text)</span>'}</div>
        <div class="rem-actions">
          <button class="mini-btn" title="Hide this bar until its trigger happens again" onclick="window.app.remReset('${r.id}')">Reset</button>
          <button class="mini-btn" title="Done: marks it complete. Switch it on again in Create to use it again." onclick="window.app.remRemove('${r.id}')">Remove</button>
        </div></div>` : ''}
    </div>`;
  }).join('');
}
// Vertically centre the pill on the campaign bar row.
function placeReminderBar() {
  const el = document.getElementById('reminder-bar'), cb = document.getElementById('campaign-bar');
  if (!el || !cb) return;
  const r = cb.getBoundingClientRect();
  el.style.top = Math.max(0, Math.round(r.top + r.height / 2 - 14)) + 'px';
}
window.addEventListener('resize', placeReminderBar);
// A little wiggle every 20 seconds so a waiting reminder is not missed (not for people who prefer less motion).
setInterval(() => {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.querySelectorAll('.rem-bar.rem-closed').forEach((b) => {
    b.classList.remove('rem-jiggle'); void b.offsetWidth; b.classList.add('rem-jiggle');
    b.addEventListener('animationend', () => b.classList.remove('rem-jiggle'), { once: true });
  });
}, 20000);

// Called when Play looks at a different milestone.
function remCheckTime() {
  if (ui.mode !== 'play' || (window.Encounters && window.Encounters.getScope() === 'encounter')) return;
  const prev = ui.remPrevTime || null;
  ui.remPrevTime = ui.curTime || null;
  if (prev === ui.curTime) { if (prev) return; }
  if (window.Reminders.onTimeChange(campaign, prev, ui.curTime, remOrderOf).length) scheduleFieldSave('reminders');
}
// Called when a person / place / scene is opened in Play.
function remFire(info) {
  if (window.Reminders.onOpen(campaign, info).length) { scheduleFieldSave('reminders'); renderReminderBar(); }
}

function remEditorHTML(ownerId, opts) {
  opts = opts || {};
  const R = window.Reminders;
  const owner = campaign.entities[ownerId];
  if (!owner) return '';
  const times = window.Query.sortedCheckpoints(campaign).filter((c) => !c.encounter);
  const isQuest = owner.type === 'quest';
  const scenes = (campaign.assignments || []).filter((a) => a.entityId === ownerId).map((a) => (campaign.contentModules || []).find((m) => m.id === a.moduleId && m.type === 'scene')).filter(Boolean);
  const uniqScenes = scenes.filter((m, i) => scenes.indexOf(m) === i);
  const encScope = window.Encounters && window.Encounters.getScope() === 'encounter';
  const rows = R.forOwner(campaign, ownerId).map((r) => {
    const t = r.trigger;
    const typeOpts = [!isQuest ? ['open', owner.type === 'location' ? 'Opening this place' : 'Opening this entity'] : null, !encScope ? ['milestone', 'Reaching a milestone'] : null, ['scene', 'Opening a scene']].filter(Boolean);
    return `<div class="rem-edit">
      <div class="inline">
        <input type="text" style="flex:1" value="${esc(r.title)}" placeholder="Reminder title (shown in the bar)" oninput="window.app.remField('${r.id}','title',this.value)">
        <label class="inline" title="Off = the reminder will not appear in Play"><input type="checkbox" ${r.enabled ? 'checked' : ''} onchange="window.app.remEnable('${r.id}',this.checked)"> On</label>
        <button class="mini-btn" title="Delete reminder" onclick="window.app.remDelete('${r.id}')">${icon('trash')}</button>
      </div>
      <textarea id="rem-text-${r.id}" class="mention-field" rows="4" placeholder="What to remember (shown when the bar is clicked) — @ mention, Ctrl+L link, Ctrl+B/I/E format" oninput="window.app.remField('${r.id}','text',this.value)">${esc(r.text)}</textarea>
      <div class="inline" style="flex-wrap:wrap">
        <span class="hint" style="margin:0">Show it when</span>
        <select onchange="window.app.remTrigger('${r.id}',this.value)">
          ${typeOpts.map(([v, l]) => `<option value="${v}" ${t.type === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
        ${t.type === 'milestone' ? `<select onchange="window.app.remTriggerTarget('${r.id}',this.value)"><option value="">(choose milestone)</option>${times.map((c) => `<option value="${c.id}" ${t.timeId === c.id ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select>` : ''}
        ${t.type === 'scene' ? `<select onchange="window.app.remTriggerTarget('${r.id}',this.value)"><option value="">(choose scene)</option>${uniqScenes.map((m) => `<option value="${m.id}" ${t.moduleId === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>` : ''}
      </div>
      ${r.enabled && r.triggered ? `<div class="hint" style="margin:4px 0 0">Showing in Play now. <button class="mini-btn" onclick="window.app.remReset('${r.id}')">Reset</button></div>` : ''}
    </div>`;
  }).join('');
  return `<div class="rem-section">
    <div class="section-label">${icon('bell')} Reminders</div>
    <p class="hint">A note that pops up as an orange bar at the top of Play when the trigger happens.</p>
    ${rows || '<p class="empty-hint">No reminders yet.</p>'}
    <button class="icon-btn" onclick="window.app.remAdd('${ownerId}')">${icon('plus')} Add reminder</button>
  </div>`;
}

function remindersActions() {
  const save = () => scheduleFieldSave('reminders');
  const get = (id) => window.Reminders.byId(campaign, id);
  return {
    remToggle(id) {
      ui.remOpen = ui.remOpen || [];
      const i = ui.remOpen.indexOf(id);
      if (i === -1) ui.remOpen.push(id); else ui.remOpen.splice(i, 1);
      renderReminderBar();
    },
    remReset(id) { window.Reminders.reset(campaign, id); persistSafely(); renderAll(); },
    remRemove(id) { window.Reminders.complete(campaign, id); persistSafely(); renderAll(); },
    remAdd(ownerId) {
      const owner = campaign.entities[ownerId];
      const type = owner && owner.type === 'quest' ? 'milestone' : 'open';
      const r = window.Reminders.create(campaign, { ownerId, trigger: { type, timeId: ui.createContentTimeId || ui.curTime || null } });
      persistSafely(); renderAll();
    },
    remField(id, field, value) { const r = get(id); if (r) { r[field] = value; save(); } },
    remEnable(id, on) { window.Reminders.setEnabled(campaign, id, on); persistSafely(); renderAll(); },
    remDelete(id) { window.Reminders.remove(campaign, id); persistSafely(); renderAll(); },
    remTrigger(id, type) {
      const r = get(id); if (!r) return;
      window.Reminders.setTrigger(campaign, id, type === 'milestone' ? { type, timeId: ui.createContentTimeId || ui.curTime || null } : { type });
      persistSafely(); renderAll();
    },
    remTriggerTarget(id, value) {
      const r = get(id); if (!r) return;
      window.Reminders.setTrigger(campaign, id, r.trigger.type === 'milestone' ? { type: 'milestone', timeId: value || null } : { type: 'scene', moduleId: value || null });
      persistSafely(); renderAll();
    }
  };
}
