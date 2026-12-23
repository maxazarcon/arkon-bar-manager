import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {timingSafeEqual} from 'node:crypto';
Object.defineProperty(crypto.subtle, 'timingSafeEqual', {value: timingSafeEqual, configurable: true});
import bridge from '../src/index.mjs';
import {allowedTools, writeTools} from '../src/tool-access.mjs';

const env = { MCP_API_KEY: 'x'.repeat(32), WP_API_MODE: 'agent-v1', WP_AGENT_USERNAME: 'mock', WP_AGENT_APP_PASSWORD: 'mock' };
const fingerprint = 'a'.repeat(64);
const id = 24;
const todayMove = { id, fingerprint, date: '2027-01-28', start_time: '20:00', end_time: '23:00', dry_run: true };
const expectedTools = ['reschedule_event', 'unpublish_event', 'set_series_flyer_from'];

async function rpc(method, params, e = env) {
  return (await bridge.fetch(new Request('https://mock.invalid/mcp', {
    method: 'POST', headers: { authorization: 'Bearer ' + env.MCP_API_KEY },
    body: JSON.stringify({jsonrpc:'2.0', id:1, method, params})
  }), e)).json();
}
const call = async (name, args, e) => (await rpc('tools/call', {name, arguments:args}, e)).result;

test('tool discovery declares scoped write actions and required fields', async () => {
  const tools = (await rpc('tools/list')).result.tools;
  for (const name of expectedTools) {
    assert(allowedTools.has(name) && writeTools.has(name));
    const tool = tools.find(t => t.name === name);
    assert(tool);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.deepEqual(tool.inputSchema.required, name === 'reschedule_event' ? ['id', 'fingerprint', 'date'] : name === 'set_series_flyer_from' ? ['id', 'fingerprint', 'from_date', 'media_id'] : ['id', 'fingerprint']);
  }
  assert.equal(tools.length, 14);
});

test('typed requests preserve WordPress verdicts, including approval and refusal', async t => {
  const sequence = [
    ['reschedule_event', todayMove, 'reschedule-checked', 200, {outcome:'applied', details:{dry_run:true}}],
    ['set_series_flyer_from', {id,fingerprint,from_date:'2027-01-01',media_id:2292,dry_run:true}, 'flyer-changeover-checked', 200, {outcome:'applied', details:{dry_run:true}}],
    ['unpublish_event', {id,fingerprint}, 'unpublish-checked', 202, {outcome:'approval_required', change_id:17}],
    ['reschedule_event', todayMove, 'reschedule-checked', 409, {outcome:'refused',duplicate_of:30}]
  ];
  for (const [name,args,route,status,payload] of sequence) {
    const mock = t.mock.method(globalThis,'fetch', async (url, init) => {
      assert.equal(String(url), 'https://slimsdivebar.com/wp-json/abm/v1/events/'+id+'/'+route);
      assert.equal(init.method,'POST');
      assert.equal(init.redirect,'manual');
      const {id: ignored, ...body} = args;
      assert.deepEqual(JSON.parse(init.body),body);
      return Response.json(payload,{status});
    });
    const out = await call(name,args);
    assert.equal(out.isError,false,out.content[0].text);
    assert.deepEqual(JSON.parse(out.content[0].text),payload);
    assert.equal(mock.mock.callCount(),1);
    mock.mock.restore();
  }
});

test('unpublish previews and live changes verify the same record and exactly one removed date', async t => {
  const date = '2027-01-28';
  for (const dry_run of [true, false]) {
    const event = {id, date, status: dry_run ? 'publish' : 'draft'};
    const data = {outcome:'applied', details: dry_run ? {dry_run:true} : {checked_unpublish:true}, event, removed:[date], added:[]};
    const mock = t.mock.method(globalThis, 'fetch', async (url, init) => {
      assert.equal(String(url), 'https://slimsdivebar.com/wp-json/abm/v1/events/'+id+'/unpublish-checked');
      assert.deepEqual(JSON.parse(init.body), {fingerprint,dry_run});
      return Response.json(data);
    });
    const out = await call('unpublish_event',{id,fingerprint,dry_run});
    assert.equal(out.isError,false,out.content[0].text);
    assert.deepEqual(JSON.parse(out.content[0].text),data);
    assert.equal(mock.mock.callCount(),1);
    mock.mock.restore();
  }
});

test('unverified cancellations are errors and never retried', async t => {
  const date = '2027-01-28';
  const event = {id, date, status:'draft'};
  for (const patch of [
    {event:null}, {event:{...event,status:'publish'}}, {event:{...event,id:25}},
    {details:{dry_run:true}}, {removed:[date,date]}, {removed:['2027-01-29']}, {added:[date]}
  ]) {
    const mock = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({outcome:'applied', event, removed:[date], added:[], ...patch}));
    const out = await call('unpublish_event',{id,fingerprint});
    assert.equal(out.isError,true);
    assert.match(out.content[0].text,/Could not verify/);
    assert.equal(mock.mock.callCount(),1);
    mock.mock.restore();
  }
});

test('invalid, legacy, and broadened requests never reach WordPress', async t => {
  const mock = t.mock.method(globalThis,'fetch', async () => { throw new Error('unexpected network'); });
  for (const args of [
    {...todayMove,id:-1},{...todayMove,date:'2027-02-31'},{...todayMove,fingerprint:'bad'},
    {...todayMove,start_time:'close'},{...todayMove,dry_run:'false'},{...todayMove,status:'trash'},
    {...todayMove,recurrence:{type:'weekly'}}
  ]) assert.equal((await call('reschedule_event',args)).isError,true);
  for (const args of [{id}, {id,fingerprint,status:'trash'}, {id,fingerprint,dry_run:'false'},
    {id,fingerprint,approved:true}, {id:[id],fingerprint}, {id,fingerprint:'bad'}]) {
    assert.equal((await call('unpublish_event',args)).isError,true);
  }
  assert.equal((await call('unpublish_event',{id,fingerprint},{...env,WP_API_MODE:'legacy'})).isError,true);
  assert.equal((await call('set_series_flyer_from',{id,fingerprint,from_date:'2027-01-01',media_id:-1})).isError,true);
  assert.equal(mock.mock.callCount(),0);
});

test('stale server fingerprint fails closed, without a generic-route retry', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({code:'abm_event_changed'}, {status:409}));
  const out = await call('unpublish_event',{id,fingerprint});
  assert.equal(out.isError,true);
  assert.match(out.content[0].text, /abm_event_changed/);
  assert.equal(mock.mock.callCount(),1);
});

test('recovered OAuth source has no unresolved bundle helper', () => {
  assert.doesNotMatch(readFileSync(new URL('../src/oauth.mjs', import.meta.url), 'utf8'), /\b__name\(/);
});
