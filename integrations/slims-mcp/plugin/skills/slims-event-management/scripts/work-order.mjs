// Offline only. Read a native Google Docs snapshot and an explicit outcome list.
// Emit the Google Drive connector's batch_update_document arguments, never send them.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const colors = {verified: {green: 1}, pending: {red: 1, green: 1}};
const datedHeading = /^add\s+\d{1,2}[-/]\d{1,2}(?:[-/]\d{2,4})?\s*:?$/i;
const bodyOf = tab => (tab.documentTab ?? tab).body?.content;
const rowsOf = paragraph => paragraph?.elements ?? [];
const plainText = paragraph => rowsOf(paragraph).map(e => e.textRun?.content ?? '').join('');
const label = paragraph => plainText(paragraph).replace(/\n$/, '');
const matches = (run, color) => {
  const rgb = run.textRun?.textStyle?.backgroundColor?.color?.rgbColor;
  return rgb && ['red','green','blue'].every(key => (rgb[key] ?? 0) === (color[key] ?? 0));
};

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function findTab(tabs, id) {
  for (const tab of tabs ?? []) {
    if ((tab.tabId ?? tab.tabProperties?.tabId) === id) return tab;
    const nested = findTab(tab.childTabs, id);
    if (nested) return nested;
  }
}

// Only the first dated Add block is automatic. An unusual layout needs inspection.
function activeRows(content, heading) {
  check(Array.isArray(content) && typeof heading === 'string' && datedHeading.test(heading.trim()),
    'Expected a tab body and a dated Add heading');
  const first = content.findIndex(row => datedHeading.test(label(row.paragraph).trim()));
  check(first >= 0 && label(content[first].paragraph) === heading, 'Top heading changed or missing');
  const rows = new Map();
  for (const row of content.slice(first + 1)) {
    const p = row.paragraph;
    if (!p) break;
    const text = label(p).trim();
    const style = p.paragraphStyle?.namedStyleType;
    if (!text) continue;
    if (datedHeading.test(text) || /^(?:add|updates?|changes?)\s*:/i.test(text)
        || (style && style !== 'NORMAL_TEXT') || text.endsWith(':')) break;
    check(!rows.has(row.startIndex), 'Duplicate native paragraph index');
    rows.set(row.startIndex, row);
  }
  return rows;
}

export function plan({document, tabId, heading, outcomes}) {
  const {documentId, revisionId, tabs} = document ?? {};
  check([documentId, revisionId, tabId].every(v => typeof v === 'string' && v.trim()),
    'Require document, revision and tab IDs');
  const tab = findTab(tabs, tabId);
  check(tab, 'Tab missing');
  check(Array.isArray(outcomes), 'Expected an explicit outcomes array');
  const rows = activeRows(bodyOf(tab), heading);
  const requests = [];
  const seen = new Set();
  for (const {startIndex, text, status} of outcomes) {
    check(Number.isSafeInteger(startIndex) && startIndex > 0 && !seen.has(startIndex),
      'Invalid or repeated source index');
    seen.add(startIndex);
    const row = rows.get(startIndex);
    check(row && label(row.paragraph) === text, 'Source changed or outside the active block');
    if (status === 'untouched') continue;
    check(typeof status === 'string' && Object.hasOwn(colors, status), 'Unknown outcome');
    const {paragraph, endIndex} = row;
    check(!paragraph.paragraphStyle?.shading, 'Existing paragraph shading requires inspection');
    // Docs offsets use UTF-16. Validate the returned range, keeping its terminal newline.
    const runs = rowsOf(paragraph);
    check(runs.every(e => typeof e.textRun?.content === 'string') && !/[\r\n]/.test(text)
      && plainText(paragraph) === text + '\n' && endIndex === startIndex + text.length + 1,
      'Expected one complete plain text paragraph with native endpoints');
    const rgbColor = colors[status];
    if (runs.every(run => matches(run, rgbColor))) continue;
    requests.push({updateTextStyle: {
      range: {tabId, startIndex, endIndex},
      textStyle: {backgroundColor: {color: {rgbColor: {...rgbColor}}}},
      fields: 'backgroundColor'
    }});
  }
  return {document_id: documentId, write_control: {requiredRevisionId: revisionId}, requests};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = plan(JSON.parse(readFileSync(0, 'utf8')));
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON input' : error.message);
    process.exitCode = 1;
  }
}
