const assert = require('assert');
const R = require('../src/reminders');
function ok(m) { console.log('ok  -', m); }
const c = { reminders: [] };
const order = { t1: 1, t2: 2, t3: 3, t4: 4 };
const orderOf = (id) => (id in order ? order[id] : null);

const a = R.create(c, { ownerId: 'npc1', title: 'Ask about the key', text: 'He knows more', trigger: { type: 'open' } });
const m = R.create(c, { ownerId: 'loc1', title: 'Storm', text: 'Rain starts', trigger: { type: 'milestone', timeId: 't3' } });
const s = R.create(c, { ownerId: 'loc1', title: 'Scene', text: 'x', trigger: { type: 'scene', moduleId: 'mod1' } });
assert.strictEqual(R.forOwner(c, 'loc1').length, 2); ok('create + forOwner');

assert.strictEqual(R.onOpen(c, { entityId: 'other' }).length, 0);
assert.strictEqual(R.onOpen(c, { entityId: 'npc1' }).length, 1);
assert.strictEqual(R.active(c).length, 1);
assert.strictEqual(R.onOpen(c, { entityId: 'npc1' }).length, 0); ok('open trigger fires once and stays');

R.reset(c, a.id);
assert.strictEqual(R.active(c).length, 0);
assert.strictEqual(R.onOpen(c, { entityId: 'npc1' }).length, 1); ok('reset hides until triggered again');

R.complete(c, a.id);
assert.strictEqual(R.active(c).length, 0);
assert.strictEqual(R.onOpen(c, { entityId: 'npc1' }).length, 0); ok('remove (complete) never fires again');
R.setEnabled(c, a.id, true);
assert.strictEqual(R.onOpen(c, { entityId: 'npc1' }).length, 1); ok('re-enabling in Create brings it back');

assert.strictEqual(R.onOpen(c, { moduleId: 'mod1' }).length, 1); ok('scene trigger');

assert.strictEqual(R.onTimeChange(c, null, 't1', orderOf).length, 0);
assert.strictEqual(R.onTimeChange(c, 't1', 't2', orderOf).length, 0);
assert.strictEqual(R.onTimeChange(c, 't2', 't3', orderOf).length, 1); ok('milestone reached');
R.reset(c, m.id);
assert.strictEqual(R.onTimeChange(c, 't3', 't2', orderOf).length, 0);
assert.strictEqual(R.onTimeChange(c, 't2', 't4', orderOf).length, 1); ok('milestone jumped past');
R.reset(c, m.id);
assert.strictEqual(R.onTimeChange(c, null, 't3', orderOf).length, 1); ok('first look exact match');
R.reset(c, m.id);
assert.strictEqual(R.onTimeChange(c, null, 't4', orderOf).length, 0); ok('first look past does not fire');

R.removeForOwner(c, 'loc1');
assert.strictEqual(R.forOwner(c, 'loc1').length, 0); ok('removeForOwner');

const d = { reminders: [null, { id: 'x', title: 5, trigger: { type: 'bogus' }, triggered: true }] };
R.sanitize(d);
assert.strictEqual(d.reminders.length, 1);
assert.strictEqual(d.reminders[0].trigger.type, 'open');
assert.strictEqual(d.reminders[0].title, ''); ok('sanitize');
