// Search-as-you-type over the recommendation library (GET /v1/rec-library), with MiniSearch (./minisearch.js):
//   - words are lower-cased and cut to a simple root ("extinguishers" → "extinguisher", "railings" → "railing");
//   - the word being typed matches as a prefix ("extin" → "extinguisher"), longer words allow a small typo;
//   - every typed word must match; if nothing does, any word may (fewer, weaker results rather than none);
//   - ranking: rarer words count more (BM25), then more orders used on, Standard entries ×2, same client ×1.5.
// Pure module: used by the viewer and by the backend tests (test/rec-search.mjs).
import MiniSearch from './minisearch.js';

const STOP = new Set('the a an and or of to in on at for with by from as is are be all any per into that this these those it its'.split(' '));
/** A simple root, the same for indexing and for searching (so the typed word and the text meet). */
export function stem(w) {
  if (w.length > 5 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 5 && /(ss|us|is)$/.test(w)) return w;
  if (w.length > 4 && w.endsWith('es') && /(ch|sh|x|z)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}
const term = t => { const w = t.toLowerCase(); return w.length < 2 || STOP.has(w) ? null : stem(w); };

/** entries: [{ id, text, uses, clients, standard }]; client: the open order's client (its wording ranks higher). */
export function createRecSearch(entries = [], { client = '' } = {}) {
  const ms = new MiniSearch({ fields: ['text'], storeFields: ['text', 'uses', 'clients', 'standard'], processTerm: term,
    searchOptions: { prefix: true, fuzzy: t => (t.length >= 8 ? 2 : t.length >= 5 ? 1 : 0), weights: { prefix: 0.7, fuzzy: 0.4 } } });
  ms.addAll(entries.filter(e => e?.id && e.text));
  const boost = (id, t, d) => (1 + Math.log2(1 + (d?.uses || 0))) * (d?.standard ? 2 : 1) * (client && d?.clients?.includes(client) ? 1.5 : 1);
  const shape = r => ({ id: r.id, text: r.text, uses: r.uses || 0, clients: r.clients || [], standard: !!r.standard, terms: r.terms, score: r.score });

  /** Suggestions for what is typed so far (2+ letters). */
  function search(q, limit = 8) {
    const s = String(q || '').trim(); if (s.length < 2) return [];
    let r = ms.search(s, { combineWith: 'AND', boostDocument: boost });
    if (!r.length) r = ms.search(s, { combineWith: 'OR', boostDocument: boost });
    return r.slice(0, limit).map(shape);
  }
  /** Entries close to a description (what the AI saw in a photo): at least two shared words. */
  function similar(text, limit = 3) {
    const s = String(text || '').trim(); if (!s) return [];
    return ms.search(s, { combineWith: 'OR', prefix: false, fuzzy: false, boostDocument: boost })
      .filter(r => r.terms.length >= 2).slice(0, limit).map(shape);
  }
  return { search, similar, size: ms.documentCount };
}

const escHtml = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/** The text as HTML with the matched words in <b> (terms: a result's matched index terms). */
export function highlight(text, terms = []) {
  const T = terms.map(t => String(t).toLowerCase()).filter(Boolean);
  return String(text || '').split(/(\s+)/).map(part => {
    const core = part.replace(/[^A-Za-z0-9'-]/g, '').toLowerCase(), root = core && stem(core);
    return root && T.some(t => root === t || root.startsWith(t) || t.startsWith(root)) ? `<b>${escHtml(part)}</b>` : escHtml(part);
  }).join('');
}
