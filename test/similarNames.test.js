// A person from Kodex whose name only looks like one you already have is never created or merged on its own: the DM chooses.
const assert = require('assert');
const DM = require('../src/dataModel');
const KS = require('../src/kodexSync');
let failures = 0;
function test(name, fn) { try { fn(); console.log(`ok  - ${name}`); } catch (e) { failures++; console.log(`FAIL - ${name}\n  ${e.stack}`); } }
function fresh() { const c = DM.emptyCampaign(); DM.createCheckpoint(c, { label: 'Day 1' }); return c; }
function pkg(name, id) {
  return { format: 'astratera-kodex-export', version: 2, schema: 2, app: 'kodex', exportedAt: '2026-11-28T00:00:00Z', source: { app: 'Astratera Kodex', version: '0.55.0', workspace: 'W' }, options: {}, root: id || 'k1', scope: { rootId: id || 'k1', entityIds: [id || 'k1'] }, groups: [],
    entities: [{ id: id || 'k1', kuratorId: null, kind: 'npc', type: 'npc', role: 'root', name, path: ['Oros', 'Crew'], profile: {}, sections: [], mentions: [], targets: { summary: { markdown: 'Pilot of the Midge.', hash: KS.sha1('Pilot of the Midge.') } } }], assets: [], warnings: [], dcChecks: [] };
}
const npcs = (c, n) => Object.values(c.entities).filter((e) => e.type === 'npc' && (!n || e.name === n));

test('how names are compared', () => {
  const s = KS.nameSimilarity;
  assert.ok(s('Rhex Calder', 'Rhex Calder (Pilot)'));
  assert.ok(s('Rhex Calder (Pilot)', 'Rhex Calder'));
  assert.ok(s('Mael', 'Mael Dorn'));
  assert.ok(s('Rhex Calder', 'Rhex Caldar'));
  assert.ok(s('Jürgen Voss', 'Jurgen Voss'));
  assert.strictEqual(s('Maria', 'Ann'), null);
  assert.strictEqual(s('The Captain', 'Captain Ross'), null);
});

test('a similar name is not created and not merged: the review asks', () => {
  const c = fresh(); const old = DM.createEntity(c, { type: 'npc', name: 'Rhex Calder' });
  const plan = KS.planImport(c, pkg('Rhex Calder (Pilot)'), {});
  const pe = plan.entities[0];
  assert.strictEqual(pe.ask, true); assert.strictEqual(pe.similar[0].kuratorId, old.id); assert.ok(pe.similar[0].why);
  const rep = KS.applyImport(c, pkg('Rhex Calder (Pilot)'), plan, {});
  assert.strictEqual(npcs(c).length, 1, 'nothing created while undecided');
  assert.ok(rep.flagged.some((x) => /Rhex Calder/.test(x)), JSON.stringify(rep.flagged));
});

test('"same person": merged into the existing NPC, its name is kept, the page is linked', () => {
  const c = fresh(); const old = DM.createEntity(c, { type: 'npc', name: 'Rhex Calder' });
  const p = pkg('Rhex Calder (Pilot)'); const plan = KS.planImport(c, p, { links: { k1: `k:${old.id}` } });
  assert.strictEqual(plan.entities[0].ask, false); assert.strictEqual(plan.entities[0].link.mode, 'chosen');
  KS.applyImport(c, p, plan, {});
  assert.strictEqual(npcs(c).length, 1); assert.strictEqual(old.name, 'Rhex Calder');
  assert.strictEqual(old.external.kodex.id, 'k1'); assert.strictEqual(old.summary, 'Pilot of the Midge.');
  assert.ok(!old.kodexAuto, 'an existing NPC keeps its own auto-open setting');
  const again = KS.planImport(c, p, {});
  assert.ok(!again.entities[0].ask && again.entities[0].link.mode === 'external');
});

test('"new": created, and not asked again', () => {
  const c = fresh(); DM.createEntity(c, { type: 'npc', name: 'Rhex Calder' });
  const p = pkg('Rhex Calder (Pilot)'); const plan = KS.planImport(c, p, { links: { k1: 'new' } });
  assert.strictEqual(plan.entities[0].ask, false);
  KS.applyImport(c, p, plan, {});
  assert.strictEqual(npcs(c).length, 2);
  const made = npcs(c, 'Rhex Calder (Pilot)')[0];
  assert.strictEqual(made.kodexAuto, true, 'a new NPC opens its Kodex page in Play');
  assert.deepStrictEqual([made.external.kodex.title, made.external.kodex.type, made.external.kodex.pathText], ['Rhex Calder (Pilot)', 'npc', 'Oros › Crew']);
  assert.ok(!KS.planImport(c, p, {}).entities[0].ask);
});

test('the same name (case, accents, spacing) is still merged by itself; no question', () => {
  const c = fresh(); const old = DM.createEntity(c, { type: 'npc', name: 'Jürgen  Voss' });
  const plan = KS.planImport(c, pkg('jurgen voss'), {});
  assert.strictEqual(plan.entities[0].link.mode, 'name'); assert.strictEqual(plan.entities[0].ask, false);
  assert.strictEqual(plan.entities[0].link.kuratorId, old.id);
});

test('an NPC already tied to another Kodex page is not offered; no similar name: nothing to ask', () => {
  const c = fresh(); const other = DM.createEntity(c, { type: 'npc', name: 'Rhex Calder' }); other.external = { kodex: { id: 'someone-else', map: {} } };
  assert.strictEqual(KS.planImport(c, pkg('Rhex Calder (Pilot)'), {}).entities[0].ask, false);
  const c2 = fresh(); DM.createEntity(c2, { type: 'npc', name: 'Ann' });
  assert.strictEqual(KS.planImport(c2, pkg('Maria'), {}).entities[0].ask, false);
});

test('"skip" leaves everything alone', () => {
  const c = fresh(); DM.createEntity(c, { type: 'npc', name: 'Rhex Calder' });
  const p = pkg('Rhex Calder (Pilot)'); const plan = KS.planImport(c, p, { links: { k1: 'skip' } });
  assert.strictEqual(plan.entities[0].ask, false); KS.applyImport(c, p, plan, {});
  assert.strictEqual(npcs(c).length, 1);
});

test('a speaker made from a dialog name gets the same link and opens in Play', () => {
  const c = fresh();
  const p = { format: 'astratera-kodex-export', version: 2, schema: 2, app: 'kodex', exportedAt: 'x', source: { workspace: 'W' }, options: {}, root: 'l', scope: { entityIds: ['l'] }, groups: [], assets: [], warnings: [], dcChecks: [],
    entities: [{ id: 'l', kind: 'location', type: 'location', role: 'root', name: 'Dock', profile: {}, sections: [], mentions: [], targets: { 'topic:d_a': { markdown: 'Hi', hash: KS.sha1('Hi'), title: 'Dialog', toggle: true, dialog: true, assignee: { id: 'sp', name: 'Mael', kuratorId: null } } } }] };
  KS.applyImport(c, p, KS.planImport(c, p, {}), {});
  const m = npcs(c, 'Mael')[0]; assert.ok(m && m.kodexAuto && m.external.kodex.title === 'Mael');
});

test('a dialog speaker whose name only looks like an NPC you have is not created either', () => {
  const c = fresh(); DM.createEntity(c, { type: 'npc', name: 'Mael Dorn' });
  const p = { format: 'astratera-kodex-export', version: 2, schema: 2, app: 'kodex', exportedAt: 'x', source: { workspace: 'W' }, options: {}, root: 'l', scope: { entityIds: ['l'] }, groups: [], assets: [], warnings: [], dcChecks: [],
    entities: [{ id: 'l', kind: 'location', type: 'location', role: 'root', name: 'Dock', profile: {}, sections: [], mentions: [], targets: { 'topic:d_a': { markdown: 'Hi', hash: KS.sha1('Hi'), title: 'Dialog', toggle: true, dialog: true, assignee: { id: 'sp', name: 'Mael', kuratorId: null } } } }] };
  const rep = KS.applyImport(c, p, KS.planImport(c, p, {}), {});
  assert.strictEqual(npcs(c, 'Mael').length, 0); assert.ok(rep.flagged.some((x) => /Mael/.test(x)), JSON.stringify(rep.flagged));
});

if (failures) { console.log(`${failures} failed`); process.exitCode = 1; }
