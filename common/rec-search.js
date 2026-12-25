// Search-as-you-type over the recommendation library (GET /v1/rec-library: a fixed list), with MiniSearch (./minisearch.js):
//   - words are lower-cased and cut to a simple root ("extinguishers" → "extinguisher", "railings" → "railing");
//   - the word being typed matches as a prefix ("extin" → "extinguisher"), longer words allow a small typo;
//   - every typed word must match; if nothing does, any subject word may (generic words don't count, weak matches are left out);
//   - an entry's keywords ("bbq", "GFI") are searched too, for a little less than its text, and never shown;
//   - ranking: rarer words count more (BM25).
// Pure module: used by the viewer and by the backend tests (backend/test/rec-library.mjs).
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
// Words that say nothing about the subject of a recommendation ("repair", "building", "area"). They still work when
// typed; they never make a recommendation fit a photo, nor (alone) a result when no text has every typed word.
const GENERIC = new Set(`repair repaired repairing replace replaced replacing remove removed removing removal restore restored ensure provide provided
  install installed prevent maintain maintained maintenance keep make sure need needed address correct improve inspect inspected inspection contract
  contracted contractor company professional qualified certified licensed insured recommend recommended responsible party management require required
  necessary possible proper properly regular schedule scheduled service servicing additional potential safe safely safety hazard hazardous risk issue
  damage damaged condition good poor visible observed noted viewed shown showing show present appear appearing lacking missing same currently current
  date time up well various several multiple some other one two three four building property premise site area space location located room unit
  apartment commercial residential tenant common interior exterior inside outside indoor outdoor front rear back side left right top bottom near
  nearby around along within under above against between adjacent close view photo image wall floor ground surface item material equipment system
  large small old new full open closed clear clean allow access accessible foot feet inch no not have has should must will can may they there which
  where when while so than then if also only each every use used using placed attached mounted containing including business section part
  least away working work intrusion restaurant chinese concrete direction directional reduce chance smooth even
  electrician plumber approved written annual annually fire local code`
  .split(/\s+/).map(t => stem(t)));
const term = t => { const w = t.toLowerCase(); return w.length < 2 || STOP.has(w) ? null : stem(w); };

const WEAK = 0.4;   // of the best result's score: below this a result is a weak match and is not shown
const ALSO = { barbecue: 'bbq', overgrown: 'overgrowth' };   // the photo says one, the recommendations the other
const subject = s => String(s || '').replace(/\b(barbecue|overgrown)/gi, w => `${ALSO[w.toLowerCase()]} ${w}`).split(/[^A-Za-z0-9]+/).map(term).filter(w => w && w.length > 2 && !/^\d+$/.test(w) && !GENERIC.has(w));
const tokens = s => String(s || '').split(/[^A-Za-z0-9]+/).map(term).filter(Boolean);
/** Forms of one word ("electric", "electrical") count once. */
const distinct = ws => [...new Set(ws)].sort((a, b) => a.length - b.length).filter((w, i, a) => !a.slice(0, i).some(x => x.length >= 4 && w.startsWith(x)));

/** entries: [{ id, text, keywords, only? }] */
export function createRecSearch(entries = []) {
  const ms = new MiniSearch({ fields: ['text', 'keywords'], storeFields: ['text', 'keywords'], processTerm: term,
    searchOptions: { prefix: true, fuzzy: t => (t.length >= 8 ? 2 : t.length >= 5 ? 1 : 0), weights: { prefix: 0.7, fuzzy: 0.4 }, boost: { keywords: 0.7 } } });
  ms.addAll(entries.filter(e => e?.id && e.text));
  const phrases = new Map(entries.map(e => [e.id, String(e.keywords || '').split(',').map(k => distinct(subject(k))).filter(k => k.length)]));
  const only = new Map(entries.filter(e => e.only).map(e => [e.id, e.only.split(',').map(tokens)]));
  const shape = r => ({ id: r.id, text: r.text, terms: r.terms, score: r.score });

  /** Suggestions for what is typed so far (2+ letters). */
  function search(q, limit = 8) {
    const s = String(q || '').trim(); if (s.length < 2) return [];
    let r = ms.search(s, { combineWith: 'AND' });
    if (!r.length) {   // no text has every word: any subject word may match, close to the best only
      const q = subject(s); if (!q.length) return [];
      r = ms.search(q.join(' '), { combineWith: 'OR' }); r = r.filter(x => x.score >= r[0].score * WEAK);
    }
    return r.slice(0, limit).map(shape);
  }
  /** Entries that fit a photo. text: what is known about it; focus: the part about its problem (hazards), if any.
   *  Only subject words count. An entry needs two of them, or one when that is what it is mostly about; with a focus,
   *  one must come from it. Entries with one of their keyword phrases in full rank higher; those with
   *  `only` need one of those words. Far weaker ones than the
   *  best are left out, so there may be fewer than `limit`, or none. */
  function similar(text, limit = 3, focus = '') {
    const hot = new Set(subject(focus)), q = [...new Set([...hot, ...subject(text)])]; if (!q.length) return [];
    const seen = new Set(tokens(`${text} ${focus}`)), fits = id => !only.has(id) || only.get(id).some(k => k.every(w => seen.has(w)));
    const r = ms.search(q.join(' '), { combineWith: 'OR', prefix: false, fuzzy: false, filter: x => fits(x.id), boostTerm: t => (hot.has(t) ? 2 : 1) })
      .map(x => { const own = subject(x.text), hit = new Set(x.terms), n = distinct(x.terms).length;
        const share = Math.min(1, distinct(own.filter(w => hit.has(w))).length / Math.max(1, distinct(own).length));
        const phrase = phrases.get(x.id).some(k => k.length > 1 && k.every(w => hit.has(w)) && (!hot.size || k.some(w => hot.has(w))));
        return { ...x, n, share, phrase, main: hit.has(own[0]), score: x.score * (0.5 + share + (phrase ? 0.5 : 0)) }; })
      .filter(x => ((x.n >= 2 && (hot.size || x.phrase || x.share >= 0.3)) || x.share > 0.5 || (hot.size && x.share === 0.5 && x.main)) && (!hot.size || x.terms.some(t => hot.has(t))))
      .sort((a, b) => b.score - a.score);
    return r.filter(x => x.score >= r[0].score * WEAK).slice(0, limit).map(shape);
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
