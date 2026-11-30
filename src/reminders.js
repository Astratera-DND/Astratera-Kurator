// Reminders: a note to yourself that pops up at the top of Play mode when something happens.
//
//   campaign.reminders = [{
//     id, ownerId,          // the person / place it was written on (null = none)
//     title, text,          // the bar shows the title, a click reveals the text
//     trigger: { type: 'open' }                      // when the owner is opened in Play
//            | { type: 'milestone', timeId }         // when Play reaches (or jumps past) this milestone
//            | { type: 'scene', moduleId },          // when this scene is opened in Play
//     enabled,              // switched on in Create. "Remove" in Play switches it off again.
//     triggered,            // currently showing at the top of Play
//     triggeredAt, createdAt
//   }]
//
// Play: a reminder that fires stays at the top (it is saved with the campaign) until you press
// Reset (hide it, it can fire again) or Remove (done; switch it on again in Create to use it again).
(function () {

const TYPES = ['open', 'milestone', 'scene'];
const makeId = () => `rem_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

function list(c) { return Array.isArray(c.reminders) ? c.reminders : []; }
function ensure(c) { if (!Array.isArray(c.reminders)) c.reminders = []; return c.reminders; }
function byId(c, id) { return list(c).find((r) => r.id === id) || null; }
function forOwner(c, ownerId) { return list(c).filter((r) => r.ownerId === ownerId); }
function ownerOf(r) { return r.ownerId || null; }

function cleanTrigger(t) {
  const type = t && TYPES.includes(t.type) ? t.type : 'open';
  if (type === 'milestone') return { type, timeId: (t && t.timeId) || null };
  if (type === 'scene') return { type, moduleId: (t && t.moduleId) || null };
  return { type: 'open' };
}

function create(c, { ownerId = null, title = '', text = '', trigger } = {}) {
  const r = { id: makeId(), ownerId, title: String(title), text: String(text), trigger: cleanTrigger(trigger), enabled: true, triggered: false, triggeredAt: null, createdAt: new Date().toISOString() };
  ensure(c).push(r);
  return r;
}
function remove(c, id) { c.reminders = list(c).filter((r) => r.id !== id); }
function removeForOwner(c, ownerId) { c.reminders = list(c).filter((r) => r.ownerId !== ownerId); }
function setTrigger(c, id, trigger) { const r = byId(c, id); if (r) { r.trigger = cleanTrigger(trigger); r.triggered = false; r.triggeredAt = null; } return r; }

// Create mode: switch a reminder on or off. Switching on starts it fresh.
function setEnabled(c, id, on) {
  const r = byId(c, id); if (!r) return null;
  r.enabled = !!on; r.triggered = false; r.triggeredAt = null;
  return r;
}
// Play: "Reset" hides the bar until the trigger happens again. "Remove" marks it done.
function reset(c, id) { const r = byId(c, id); if (r) { r.triggered = false; r.triggeredAt = null; } return r; }
function complete(c, id) { const r = byId(c, id); if (r) { r.enabled = false; r.triggered = false; r.triggeredAt = null; } return r; }

function fire(r) { r.triggered = true; r.triggeredAt = new Date().toISOString(); }
function armed(r) { return r.enabled !== false && !r.triggered; }

// Something was opened in Play: a person or place (entityId) or a scene (moduleId). Returns the reminders that just fired.
function onOpen(c, { entityId, moduleId } = {}) {
  const hit = [];
  list(c).forEach((r) => {
    if (!armed(r)) return;
    if (r.trigger.type === 'open' && entityId && r.ownerId === entityId) { fire(r); hit.push(r); }
    else if (r.trigger.type === 'scene' && moduleId && r.trigger.moduleId === moduleId) { fire(r); hit.push(r); }
  });
  return hit;
}

// Play moved from one milestone to another. `orderOf(timeId)` gives the position in the timeline (or null).
// Fires when the new milestone is the reminder's milestone, or when a jump went past it.
// With no previous milestone (first look) only an exact match fires.
function onTimeChange(c, prevTimeId, curTimeId, orderOf) {
  const hit = [];
  const cur = curTimeId ? orderOf(curTimeId) : null;
  if (cur == null) return hit;
  const prev = prevTimeId ? orderOf(prevTimeId) : null;
  list(c).forEach((r) => {
    if (!armed(r) || r.trigger.type !== 'milestone' || !r.trigger.timeId) return;
    const at = orderOf(r.trigger.timeId);
    if (at == null) return;
    const reached = prev == null ? cur === at : (prev < at && cur >= at) || (prevTimeId !== curTimeId && cur === at);
    if (reached) { fire(r); hit.push(r); }
  });
  return hit;
}

// The ones showing at the top of Play, oldest first.
function active(c) {
  return list(c).filter((r) => r.enabled !== false && r.triggered).sort((a, b) => String(a.triggeredAt).localeCompare(String(b.triggeredAt)));
}

// What the trigger means, in words. `names` = { time(id), module(id), owner(id) } label lookups.
function triggerText(r, names) {
  const n = names || {};
  if (r.trigger.type === 'milestone') return `when “${(n.time && n.time(r.trigger.timeId)) || 'a milestone'}” is reached`;
  if (r.trigger.type === 'scene') return `when the scene “${(n.module && n.module(r.trigger.moduleId)) || 'a scene'}” is opened`;
  return `when ${(n.owner && r.ownerId && n.owner(r.ownerId)) || 'it'} is opened`;
}

// Repair a campaign loaded from disk.
function sanitize(c) {
  if (!Array.isArray(c.reminders)) return;
  c.reminders = c.reminders.filter((r) => r && typeof r === 'object' && typeof r.id === 'string').map((r) => ({
    id: r.id, ownerId: typeof r.ownerId === 'string' ? r.ownerId : null, title: typeof r.title === 'string' ? r.title : '', text: typeof r.text === 'string' ? r.text : '',
    trigger: cleanTrigger(r.trigger), enabled: r.enabled !== false, triggered: !!r.triggered && r.enabled !== false, triggeredAt: r.triggered ? (r.triggeredAt || null) : null, createdAt: r.createdAt || null
  }));
}

const api = { TYPES, list, ensure, byId, forOwner, ownerOf, create, remove, removeForOwner, setTrigger, setEnabled, reset, complete, onOpen, onTimeChange, active, triggerText, sanitize };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else window.Reminders = api;

})();
