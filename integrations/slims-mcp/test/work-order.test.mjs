import {readFileSync, readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {plan} from '../skills/slims-event-management/scripts/work-order.mjs';

const source = new URL('../skills/slims-event-management/', import.meta.url);
const packaged = new URL('../plugin/skills/slims-event-management/', import.meta.url);
const green = {green: 1};
const yellow = {green: 1, red: 1};
const highlight = rgbColor => ({color: {rgbColor}});

function sample() {
  let cursor = 1;
  const content = [{endIndex: 1}];
  function line(...fragments) {
    const startIndex = cursor;
    const elements = fragments.map((part, i) => {
      const content = part + (i === fragments.length - 1 ? '\n' : '');
      const startIndex = cursor;
      cursor += content.length;
      const textStyle = i ? {link: {url: 'https://example.org/'}} : {bold: true};
      return {startIndex, endIndex: cursor, textRun: {content, textStyle}};
    });
    content.push({startIndex, endIndex: cursor,
      paragraph: {elements, paragraphStyle: {namedStyleType: 'NORMAL_TEXT'}}});
    return {startIndex, text: fragments.join('')};
  }
  const heading = line('Add 12/27:');
  const done = line('12/31: 🎶 Late show ', 'and flyer');
  const pending = line('1/2: Time in dispute');
  const untouched = line('1/3: Separate project');
  const gap = line('');
  const previous = line('Add 12/01:');
  const old = line(done.text);
  const tabId = 't.2';
  const document = {documentId: 'test-id', revisionId: 'fresh', tabs: [
    {tabId: 't.0', body: {content: []}},
    {tabId, body: {content}}
  ]};
  const outcomes = [
    {...done, status: 'verified'},
    {...pending, status: 'pending'},
    {...untouched, status: 'untouched'}
  ];
  return {input: {document, tabId, heading: heading.text, outcomes}, content,
    heading, done, pending, untouched, gap, previous, old};
}

test('uses only native text highlights across the entire line and guards the revision', () => {
  const {input, done, pending, untouched} = sample();
  const before = structuredClone(input);
  const result = plan(input);
  assert.deepEqual(input, before);
  const paint = (row, next, color) => ({updateTextStyle: {
    range: {tabId: 't.2', startIndex: row.startIndex, endIndex: next.startIndex},
    fields: 'backgroundColor',
    textStyle: {backgroundColor: highlight(color)}
  }});
  assert.deepEqual(result, {document_id: 'test-id', write_control: {requiredRevisionId: 'fresh'},
    requests: [paint(done, pending, green), paint(pending, untouched, yellow)]});
});

test('preserves mixed styles, omitted and untouched rows, and skips correct colors', () => {
  const {input, content} = sample();
  for (const i of [2, 3, 4, 7]) {
    for (const run of content[i].paragraph.elements) {
      run.textRun.textStyle.backgroundColor = highlight(i === 2 ? {red: 0, green: 1, blue: 0} : yellow);
    }
  }
  const before = structuredClone(content);
  assert.deepEqual(plan(input).requests, []);
  assert.deepEqual(before, content);
  input.outcomes.pop();
  delete content[2].paragraph.elements[1].textRun.textStyle.backgroundColor;
  const fixes = plan(input).requests;
  assert.equal(fixes.length, 1);
  assert.equal(fixes[0].updateTextStyle.range.startIndex, content[2].startIndex);
  content[2].paragraph.elements[1].textRun.textStyle.backgroundColor = highlight(green);
  input.outcomes[1].status = 'verified';
  const resolved = plan(input).requests;
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].updateTextStyle.range.startIndex, content[3].startIndex);
  assert.deepEqual(resolved[0].updateTextStyle.textStyle.backgroundColor, highlight(green));
});

test('refuses headings, spacers, previous blocks and stale or conflicting selections', () => {
  const {input, heading, gap, previous, old, done} = sample();
  for (const invalid of [heading, gap, previous, old, {...done, text: 'Different target'}]) {
    assert.throws(() => plan({...input, outcomes: [{...invalid, status: 'verified'}]}));
  }
  assert.throws(() => plan({...input, heading: previous.text}));
  assert.throws(() => plan({...input, tabId: 't.0'}));
  assert.throws(() => plan({...input, tabId: 'missing'}));
  assert.throws(() => plan({...input, document: {...input.document, revisionId: ''}}));
  assert.throws(() => plan({...input, outcomes: [...input.outcomes, {...done, status: 'pending'}]}));
  assert.throws(() => plan({...input, outcomes: [{...done, status: 'preview'}]}));
});

test('stops on shading, invalid ranges or non-text content before emitting a batch', () => {
  for (const change of [
    r => {r.paragraph.paragraphStyle.shading = {backgroundColor: highlight(green)};},
    r => {r.endIndex--;},
    r => {r.paragraph.elements.push({inlineObjectElement: {}});}
  ]) {
    const {input, content} = sample();
    change(content[3]);
    assert.throws(() => plan(input));
  }
});

test('handles both connector and native nested tab shapes', () => {
  const {input, content} = sample();
  const expected = plan(input);
  input.document.tabs = [{tabId: 'outer', childTabs: [
    {tabProperties: {tabId: input.tabId}, documentTab: {body: {content}}}
  ]}];
  assert.deepEqual(plan(input), expected);
});

test('the distributed skill stays identical and its offline CLI produces a valid batch', () => {
  const paths = root => readdirSync(root, {recursive: true, withFileTypes: true})
    .filter(file => file.isFile())
    .map(file => file.parentPath.slice(fileURLToPath(root).length) + '/' + file.name)
    .map(path => path.replace(/^\//, '')).sort();
  assert.deepEqual(paths(packaged), paths(source));
  for (const file of paths(source)) {
    assert.deepEqual(readFileSync(new URL(file, packaged)), readFileSync(new URL(file, source)));
  }
  const {input} = sample();
  const run = data => spawnSync(process.execPath, ['scripts/work-order.mjs'],
    {cwd: packaged, input: JSON.stringify(data), encoding: 'utf8'});
  const result = run(input);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), plan(input));
  const invalid = run({...input, heading: 'Add 8/1:'});
  assert.notEqual(invalid.status, 0);
  assert.equal(invalid.stdout, '');
});
