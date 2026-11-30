// Kodex 0.55 dialog markers: on a place the dialog is written into the text, spoken by the NPC; nothing becomes a topic on the place.
const assert = require('assert');
const DM = require('../src/dataModel');
const KS = require('../src/kodexSync');
const Q = require('../src/query');

let failures = 0;
function test(name, fn) { try { fn(); console.log(`ok  - ${name}`); } catch (e) { failures++; console.log(`FAIL - ${name}\n  ${e.stack}`); } }
const sha = KS.sha1;
const clone = (v) => JSON.parse(JSON.stringify(v));
function fresh() { const c = DM.emptyCampaign(); DM.createCheckpoint(c, { label: 'Day 1' }); return c; }
function imp(c, p) { const plan = KS.planImport(c, p, {}); return { plan, report: KS.applyImport(c, p, plan, {}) }; }
const T = (markdown, extra) => Object.assign({ markdown, hash: sha(markdown) }, extra);
const MARK = (name, key) => `[Dialog${name ? ': ' + name : ''}](kodex-dialog:${key})`;
function pkg(opts) {
  const o = Object.assign({ speaker: true, features: true }, opts || {});
  const rhex = { id: 'k-rhex', kuratorId: null, kind: 'npc', type: 'npc', role: 'speaker', name: 'Rhex', profile: {}, sections: [], mentions: [], targets: {} };
  const dlgA = T('Gehen wir da runter, Boss?', { title: 'Dialog', toggle: true, dialog: true, assignee: { id: 'k-rhex', name: 'Rhex', kuratorId: null }, placedIn: 'description' });
  const dlgB = T('Wer ist da?', { title: 'Dialog', toggle: true, dialog: true, assignee: { id: 'k-mael', name: 'Mael', kuratorId: null }, placedIn: 'beat:t_mine' });
  const dlgC = T('Danke.', { title: 'Dialog', toggle: true, dialog: true, assignee: null, placedIn: 'beat:t_mine' });
  const desc = `You land.\n\n${MARK('Rhex', 'd_aaa')}\n\nThe ramp lowers.`;
  const mine = `Into the mine.\n\n${MARK('Mael', 'd_bbb')}\n\nA bend.\n\n${MARK('', 'd_ccc')}\n\nEnd.`;
  const loc = { id: 'k-loc', kuratorId: null, kind: 'location', type: 'location', role: 'root', name: 'Dock', profile: {}, sections: [], mentions: [], presentHere: [], targets: {
    description: T(desc, { combined: true }), 'beat:t_mine': T(mine, { title: 'Mine', toggle: true }),
    'topic:d_aaa': dlgA, 'topic:d_bbb': dlgB, 'topic:d_ccc': dlgC, presence: { value: [], hash: sha(''), readonly: true } } };
  const ents = [loc]; if (o.speaker) ents.push(rhex);
  const p = { format: 'astratera-kodex-export', version: 2, schema: 2, app: 'kodex', exportedAt: '2026-11-28T00:00:00Z', source: { app: 'Astratera Kodex', version: '0.55.0', workspace: 'W' }, options: {}, root: 'k-loc', scope: { rootId: 'k-loc', entityIds: ['k-loc'] }, groups: [], entities: ents, assets: [], warnings: [], dcChecks: [] };
  if (o.features) p.features = ['dialog-markers'];
  return p;
}
const byName = (c, n) => Object.values(c.entities).find((e) => e.name === n);
const mods = (c, entityId, type) => (c.assignments || []).filter((a) => a.entityId === entityId).map((a) => c.contentModules.find((m) => m.id === a.moduleId)).filter((m) => m && m.type === type);

test('dialog is written into the text, spoken by the NPC; no topics on the place or on the NPC', () => {
  const c = fresh(); imp(c, pkg());
  const loc = byName(c, 'Dock'), rhex = byName(c, 'Rhex'), mael = byName(c, 'Mael');
  assert.ok(rhex && mael, 'speaker in the package and speaker only named: both exist');
  assert.strictEqual(Object.values(c.entities).filter((e) => e.name === 'Rhex').length, 1);
  const d = mods(c, loc.id, 'description')[0].html;
  assert.ok(d.includes(`[[DLG:d_aaa]][[SAY:${rhex.id}]]Gehen wir da runter, Boss?[[/SAY]][[/DLG]]`), d);
  assert.ok(d.indexOf('You land.') < d.indexOf('[[DLG:d_aaa]]') && d.indexOf('[[DLG:d_aaa]]') < d.indexOf('The ramp lowers.'), 'position kept');
  const b = mods(c, loc.id, 'beat')[0].text;
  assert.ok(b.includes(`[[DLG:d_bbb]][[SAY:${mael.id}]]Wer ist da?[[/SAY]][[/DLG]]`), b);
  assert.ok(b.includes('[[DLG:d_ccc]]Danke.[[/DLG]]') && !/\[\[SAY[^\]]*\]\]Danke/.test(b), 'no speaker: no SAY');
  assert.strictEqual(mods(c, loc.id, 'topic').length + mods(c, rhex.id, 'topic').length + mods(c, mael.id, 'topic').length, 0);
});

test('Play: the DLG labels never show', () => {
  const c = fresh(); imp(c, pkg());
  const loc = byName(c, 'Dock'); const html = Q.renderMentions(mods(c, loc.id, 'beat')[0].text, c).html;
  assert.ok(!/DLG/.test(html) && /Danke/.test(html) && /Wer ist da/.test(html), html);
  assert.ok(!/DLG/.test(Q.truncatePreservingMarkers ? Q.renderMentions('[[DLG:d_x]]hi[[/DLG]]', c).html : ''));
});

test('re-import is unchanged; a dialog edited in Kodex updates the text in place', () => {
  const c = fresh(); imp(c, pkg());
  const again = KS.planImport(c, pkg(), {});
  assert.ok(!again.counts.new && !again.counts.kodex && !again.counts.conflict, JSON.stringify(again.counts));
  const k2 = pkg(); const t = k2.entities[0].targets['topic:d_aaa']; t.markdown = 'Gehen wir dort hinunter?'; t.hash = sha(t.markdown);   // parent text and hash do not change
  const p2 = KS.planImport(c, k2, {});
  assert.ok(p2.counts.kodex >= 1, JSON.stringify(p2.counts));
  KS.applyImport(c, k2, p2, {});
  const d = mods(c, byName(c, 'Dock').id, 'description')[0].html;
  assert.ok(d.includes('Gehen wir dort hinunter?') && !d.includes('runter, Boss'), d);
});

test('without the feature flag nothing changes: the dialog is a topic on its NPC', () => {
  const p = pkg({ features: false });
  const c = fresh(); imp(c, p);
  assert.strictEqual(mods(c, byName(c, 'Rhex').id, 'topic').length, 1);
  assert.ok(!/DLG/.test(mods(c, byName(c, 'Dock').id, 'description')[0].html));
});

test('a dialog with no marker in any text is still imported as a topic (nothing is lost)', () => {
  const p = pkg(); p.entities[0].targets.description = T('You land.', { combined: true });
  const c = fresh(); imp(c, p);
  assert.strictEqual(mods(c, byName(c, 'Rhex').id, 'topic').length, 1);
});

test('export: markers go back in place, nothing is repeated, and only an edited dialog is sent as its own topic', () => {
  const c = fresh(); imp(c, pkg());
  const loc = byName(c, 'Dock'), rhex = byName(c, 'Rhex');
  let ex = KS.buildKuratorExport(c, { campaignId: 'x', campaignName: 'x', onlyChanged: true });
  assert.strictEqual(ex.pkg.entities.filter((e) => e.name === 'Dock').length, 0, 'nothing changed, nothing sent');
  const m = mods(c, loc.id, 'description')[0]; m.html = m.html.replace('Gehen wir da runter, Boss?', 'Gehen wir hinunter?');
  ex = KS.buildKuratorExport(c, { campaignId: 'x', campaignName: 'x', onlyChanged: true });
  const e = ex.pkg.entities.find((x) => x.name === 'Dock'); assert.ok(e);
  assert.ok(e.targets.description.markdown.includes(MARK('Rhex', 'd_aaa')), e.targets.description.markdown);
  assert.ok(!/hinunter/.test(e.targets.description.markdown), 'the lines are not repeated in the text');
  assert.strictEqual(e.targets['topic:d_aaa'].markdown, 'Gehen wir hinunter?');
  assert.strictEqual(e.targets['topic:d_aaa'].base, sha('Gehen wir da runter, Boss?'));
  assert.ok(!e.targets['topic:d_bbb'], 'unedited dialogs are not sent');
  // after the transfer, Kodex's next export equals what we sent: nothing to do on import
  ex.commit({ ids: {} });
  const back = pkg(); back.entities[0].targets.description = T(e.targets.description.markdown, { combined: true });
  const t = back.entities[0].targets['topic:d_aaa']; t.markdown = 'Gehen wir hinunter?'; t.hash = sha(t.markdown);
  const plan = KS.planImport(c, back, {});
  assert.ok(!plan.counts.new && !plan.counts.kodex && !plan.counts.conflict && !plan.counts.kurator, JSON.stringify(plan.counts));
  ex = KS.buildKuratorExport(c, { campaignId: 'x', campaignName: 'x', onlyChanged: true });
  assert.strictEqual(ex.pkg.entities.filter((x) => x.name === 'Dock').length, 0, 'sent once, not again ' + JSON.stringify(ex.pkg.entities.map((x) => [x.name, Object.keys(x.targets)])));
});

test('NPC stub from an older import is reused when the real speaker page arrives', () => {
  const c = fresh(); imp(c, pkg({ speaker: false }));            // Rhex made from the name alone
  const stub = byName(c, 'Rhex'); assert.ok(stub && stub.external.kodex.id === 'k-rhex');
  imp(c, pkg({ speaker: true }));
  assert.strictEqual(Object.values(c.entities).filter((e) => e.name === 'Rhex').length, 1);
});

test('dialog written into a text follows its speaker when the NPC is merged / re-linked afterwards', () => {
  const c = fresh(); imp(c, pkg());                                   // Rhex made by the import
  const loc = byName(c, 'Dock'); const stub = byName(c, 'Rhex');
  const mine = DM.createEntity(c, { type: 'npc', name: 'Rhex Calder' });  // the NPC the DM already had
  mine.external = { kodex: { id: 'k-rhex', map: {} } };                // and linked to the same Kodex page
  const stubIndex = Object.keys(c.entities).indexOf(stub.id), mineIndex = Object.keys(c.entities).indexOf(mine.id);
  assert.ok(stubIndex < mineIndex, 'the import-made one is the older here; delete the stub as the DM would');
  delete c.entities[stub.id];
  assert.ok(mods(c, loc.id, 'description')[0].html.includes(`[[SAY:${stub.id}]]`));
  const p = pkg(); const plan = KS.planImport(c, p, {}); const rep = KS.applyImport(c, p, plan, {});
  const d = mods(c, loc.id, 'description')[0].html;
  assert.ok(d.includes(`[[DLG:d_aaa]][[SAY:${mine.id}]]`) && !d.includes(stub.id), d);
  assert.ok(rep.speakersFixed >= 1);
  assert.ok(!KS.planImport(c, pkg(), {}).counts.kurator, 'the text is not reported as edited in Kurator');
  const r2 = KS.applyImport(c, p, KS.planImport(c, p, {}), {}); assert.ok(!r2.speakersFixed, 'nothing left to fix');
});

test('two entities on one Kodex page: the older one speaks', () => {
  const c = fresh(); const a = DM.createEntity(c, { type: 'npc', name: 'Rhex Calder' }); a.external = { kodex: { id: 'k-rhex', map: {} } };
  const b = DM.createEntity(c, { type: 'npc', name: 'Rhex' }); b.external = { kodex: { id: 'k-rhex', map: {} } };
  imp(c, pkg({ speaker: false }));
  assert.ok(mods(c, byName(c, 'Dock').id, 'description')[0].html.includes(`[[SAY:${a.id}]]`));
});

if (failures) { console.log(`${failures} failed`); process.exitCode = 1; }
