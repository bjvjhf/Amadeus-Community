'use strict';

// A reply has one reading history. Audio steps move the Japanese line and
// gesture independently. Only complete translations enter the reading history.
window.CaptionView = (() => {
  const box = document.getElementById('subtitle');
  const scroll = document.getElementById('captionText');
  const primary = document.getElementById('subPrimary');
  const secondary = document.getElementById('subSecondary');
  const aside = document.getElementById('subAside');
  const latest = document.getElementById('captionLatest');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let owner, language, reviewing = false, frame = 0, writtenTop = 0;

  function setReview(value) {
    reviewing = value;
    latest.hidden = !value;
    cancelAnimationFrame(frame);
    frame = 0;
  }

  function writeTop(y) {
    scroll.scrollTop = y;
    writtenTop = scroll.scrollTop;
  }

  function bottom() {
    return Math.max(0, scroll.scrollHeight - scroll.clientHeight);
  }

  function follow() {
    cancelAnimationFrame(frame);
    const from = scroll.scrollTop, end = bottom();
    writtenTop = from;
    if (motion.matches || end <= from + 1) return writeTop(end);
    const start = performance.now();
    function advance(now) {
      if (Math.abs(scroll.scrollTop - writtenTop) > 1) return;
      const progress = Math.min(1, Math.max(0, (now - start) / 230));
      writeTop(from + (end - from) * (1 - (1 - progress) ** 3));
      if (progress < 1) frame = requestAnimationFrame(advance);
    }
    frame = requestAnimationFrame(advance);
  }

  // Reserve whole lines after laying out the fixed Japanese and gesture rows.
  // Otherwise a fractional top line peeks through at the end of a long reply.
  function fitRows() {
    const top = scroll.scrollTop;
    scroll.style.maxHeight = '';
    const history = scroll.firstElementChild;
    const overflow = bottom() > 0;
    scroll.classList.toggle('overflowing', overflow);
    if (!overflow) return;
    const style = getComputedStyle(scroll);
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const height = scroll.getBoundingClientRect().height - padding;
    const line = parseFloat(getComputedStyle(history).lineHeight);
    const rows = Math.floor((height + .1) / line);
    if (rows) scroll.style.maxHeight = (rows * line + padding) + 'px';
    if (scroll.scrollTop !== top) writeTop(top);
  }

  new ResizeObserver(() => {
    if (!scroll.clientHeight) return;
    fitRows();
    if (!reviewing) writeTop(bottom());
    else if (!bottom()) setReview(false);
  }).observe(document.getElementById('stage'));

  scroll.addEventListener('scroll', () => {
    if (Math.abs(scroll.scrollTop - writtenTop) < 1) return;
    writtenTop = scroll.scrollTop;
    setReview(bottom() - writtenTop > 1);
  });
  scroll.addEventListener('wheel', event => {
    if (event.deltaY < 0 && bottom() > 1) setReview(true);
  }, {passive:true});
  latest.addEventListener('click', () => {
    setReview(false);
    scroll.focus({preventScroll:true});
    follow();
  });

  function spoken(active, ja, zh, note, mode, message) {
    if (!active) {
      if (mode === 'zh_only') note = message?.asideZh || '';
      else if (mode === 'ja') note = message?.asideJa || note;
      return {ja, zh, note, earlier:'', earlierJa:''};
    }
    const {meta, index} = active;
    if (!meta.started && !meta.primed) return {ja:'', zh:'', note:'', earlier:'', earlierJa:''};
    const {pages, steps, segments} = meta;
    const step = steps[index];
    if (!step) return {ja, zh, note:'', earlier:'', earlierJa:''};
    const current = step.page;
    const through = meta.finished ? pages.length - 1 : current;
    const source = meta.msgObj.asideJa.split(/\s*／\s*/);
    const aligned = !meta.transDone || meta.notes?.length === source.length;
    const original = mode === 'ja' || (mode !== 'zh_only' && meta.transDone && !aligned);
    const notes = original ? source : aligned ? meta.notes || [] : [];
    return {
      ja: pages[current].text,
      earlierJa: pages.slice(0, current).map(p => p.text).join(''),
      earlier: segments ? segments.slice(0, through).join('') : '',
      zh: segments ? segments[through] || '' : zh,
      note: step.note < 0 ? '' : notes.slice(step.first ?? step.note, step.note + 1).join(' ／ '),
      noteId: step.note,
    };
  }

  // Hold a readable gesture briefly, without holding speech or captions. Newer
  // cues supersede pending ones. A new turn/session invalidates the timer.
  let noteTimer, noteId, readableUntil = 0;
  function visibleNote(line, reset, args) {
    clearTimeout(noteTimer);
    if (reset || !args.active) {
      noteId = null;
      readableUntil = 0;
    }
    if (line.noteId !== noteId && aside.textContent && readableUntil > performance.now()) {
      noteTimer = setTimeout(() => render(args), Math.ceil(readableUntil - performance.now()));
      return aside.textContent;
    }
    // Do not clear a translated gesture while the following one is in flight.
    if (args.active && !line.note && line.noteId >= 0 && !reset && !args.active.meta.transDone) {
      return aside.textContent;
    }
    if (line.note && (reset || line.noteId !== noteId || !aside.textContent)) {
      readableUntil = performance.now() + Math.min(5200, 2000 + 85 * line.note.length);
    }
    noteId = line.noteId;
    return line.note;
  }

  function put(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function render(args) {
    const {message, active, ja, zh, note, mode, failed} = args;
    const reset = owner !== message || language !== mode || !message;
    owner = message;
    language = mode;
    if (reset) {
      setReview(false);
      writeTop(0);
    }
    const line = spoken(active, ja, zh, note, mode, message);
    line.note = visibleNote(line, reset, args);
    const reverse = mode === 'both';
    const original = mode === 'ja' || (failed && !zh);
    // Keep Japanese on its usual row even if translation fails.
    const history = (reverse && !original) || (original && mode === 'zh') ? secondary : primary;
    const fixed = history === primary ? secondary : primary;
    const prior = original ? line.earlierJa : line.earlier;
    const current = original ? line.ja || line.zh : line.zh;
    const jp = original || mode === 'zh_only' ? '' : line.ja;
    const oldLength = history.textContent.length;
    const oldHeight = scroll.scrollHeight;
    const wasLong = box.classList.contains('long');

    if (history.parentNode !== scroll) {
      if (history === secondary) box.insertBefore(fixed, scroll);
      else scroll.after(fixed);
      scroll.replaceChildren(history);
      fixed.replaceChildren();
    }
    if (!history.firstElementChild) {
      const previous = document.createElement('span'), focus = document.createElement('span');
      previous.className = 'caption-prior';
      focus.className = 'caption-current';
      history.replaceChildren(previous, focus);
    }
    history.lang = original ? 'ja' : 'zh-CN';
    fixed.lang = 'ja';
    put(history.firstElementChild, prior);
    put(history.lastElementChild, current);
    scroll.hidden = !(prior || current);
    put(fixed, jp);
    put(aside, line.note);
    box.classList.toggle('sub-hidden', mode === 'off');
    box.classList.toggle('empty', !(prior || current || jp || line.note));
    box.classList.toggle('long', Math.max(ja.length, prior.length + current.length) > 42);
    if (reset) scroll.classList.remove('overflowing');
    if (mode === 'off' || !scroll.clientHeight) return;
    fitRows();
    if (!bottom()) {
      setReview(false);
      writeTop(0);
      return;
    }
    // When a whole screen of missed lines arrives, let the reader start
    // where they left off. Never scroll through that backlog automatically.
    if (!active || (!oldLength && prior) || scroll.scrollHeight - oldHeight > scroll.clientHeight ||
        (active.meta.finished && prior.length + current.length > oldLength)) {
      if (bottom() - scroll.scrollTop > 1) setReview(true);
    }
    if (!reviewing && (reset || oldLength !== prior.length + current.length ||
        wasLong !== box.classList.contains('long') || bottom() !== writtenTop)) follow();
  }
  return { render };
})();
