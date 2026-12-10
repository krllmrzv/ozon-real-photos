(() => {
  const jobs = new Map();
  const targets = new Map();
  const cache = new Map();
  const prefix = 'buyerPhoto:';
  const day = 86400000;
  let enabled = false;
  let running = false;
  let wakeTimer;
  let nextRequest = 0;
  let sequence = 0;

  function photoUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && /(^|\.)(ozone|ozon)\.ru$/.test(url.hostname)) return url.href;
    } catch {}
  }

  function productId(path) {
    return path.match(/^\/product\/(?:[^/]+-)?(\d+)(?:\/|$)/)?.[1];
  }

  function paint(job) {
    if (!job.ready) return;
    for (const img of job.visible) {
      img.style.setProperty('--buyer-photo', 'url("' + job.ready.url + '")');
      img.dataset.buyerCover = String(job.ready.votes);
    }
  }

  function display(job, candidate) {
    const image = new Image();
    image.onload = () => {
      if (job.best !== candidate) return;
      job.ready = candidate;
      paint(job);
      const entry = { ...candidate, time: Date.now(), complete: !job.next };
      cache.set(job.id, entry);
      chrome.storage.local.set({ [prefix + job.id]: entry }).catch(() => {});
    };
    image.onerror = () => {
      if (job.best !== candidate) return;
      job.best = job.ready;
      if (job.fromCache) {
        job.fromCache = false;
        job.next = job.start;
        cache.delete(job.id);
        chrome.storage.local.remove(prefix + job.id).catch(() => {});
        pump();
      }
    };
    image.src = candidate.url;
  }

  function parse(data, job) {
    let rows;
    let next = data.nextPage;
    for (const [key, value] of Object.entries(data.widgetStates || {})) {
      if (!/review|paginator/i.test(key)) continue;
      let widget;
      try { widget = typeof value === 'string' ? JSON.parse(value) : value; } catch { continue; }
      if (!widget) continue;
      if (Array.isArray(widget.reviews)) rows = widget.reviews;
      next ||= widget.nextPage;
    }
    if (!rows) throw Error('Missing review list');
    let best = job.best;
    for (const row of rows) {
      if (row.itemId && String(row.itemId) !== job.id) continue;
      const votes = Number(row.usefulness?.useful ?? row.likesCount ?? row.likes ?? 0);
      if (!Number.isFinite(votes) || votes <= (best?.votes ?? -1)) continue;
      const photos = row.content?.photos ?? row.photos;
      if (!Array.isArray(photos)) continue;
      for (const photo of photos) {
        const url = photoUrl(typeof photo === 'string' ? photo : photo?.url || photo?.previewUrl || photo?.image);
        if (url) { best = { votes, url }; break; }
      }
    }
    const following = next && new URL(next, new URL(job.next, location.origin));
    job.seen.add(job.next);
    const path = following && following.pathname + following.search;
    job.next = rows.length && following?.origin === location.origin &&
      productId(following.pathname) === job.id && !job.seen.has(path) ? path : null;
    if (best && best !== job.best) {
      job.best = best;
      display(job, best);
    } else if (!job.next && best && job.ready === best) {
      const entry = { ...best, time: Date.now(), complete: true };
      cache.set(job.id, entry);
      chrome.storage.local.set({ [prefix + job.id]: entry }).catch(() => {});
    }
  }

  async function pump() {
    if (running || !enabled) return;
    clearTimeout(wakeTimer);
    const jobsInView = [...jobs.values()].filter(job => job.next && job.visible.size);
    if (!jobsInView.length) return;
    const earliest = Math.max(nextRequest, Math.min(...jobsInView.map(job => job.retryAt)));
    if (earliest > Date.now()) {
      wakeTimer = setTimeout(pump, earliest - Date.now());
      return;
    }
    const job = jobsInView.filter(job => job.retryAt <= Date.now()).sort((a,b) => a.turn - b.turn)[0];
    running = true;
    job.turn = ++sequence;
    try {
      const response = await fetch('/api/entrypoint-api.bx/page/json/v2?url=' + encodeURIComponent(job.next),
        {signal: AbortSignal.timeout(10000)});
      if ([403, 429].includes(response.status) || (response.ok && response.headers.get('content-type')?.includes('text/html'))) {
        nextRequest = Date.now() + Math.max(90000, (Number(response.headers.get('Retry-After')) || 0) * 1000);
        return;
      }
      if (!response.ok) throw Error(String(response.status));
      parse(await response.json(), job);
      job.errors = 0;
    } catch (error) {
      job.retryAt = Date.now() + Math.min(60000, 1500 * 2 ** Math.min(job.errors++, 5));
      console.debug('Ozon Real Photos', job.id, error.message);
    } finally {
      running = false;
      nextRequest = Math.max(nextRequest, Date.now() + 220);
      pump();
    }
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const job = targets.get(entry.target);
      if (!job) continue;
      if (entry.isIntersecting) {
        job.visible.add(entry.target);
        if (!job.triedCache) {
          job.triedCache = true;
          const cached = cache.get(job.id);
          if (cached && cached.time > Date.now() - day) {
            job.fromCache = true;
            job.best = cached;
            if (cached.complete) job.next = null;
            display(job, cached);
          }
        }
        paint(job);
      } else job.visible.delete(entry.target);
    }
    pump();
  }, {rootMargin: '160px 0px'});

  function scan() {
    const found = new Map();
    if (enabled && /^\/(search|category)(\/|$)/.test(location.pathname)) {
      for (const link of document.querySelectorAll('a[href*="/product/"]')) {
        const id = productId(link.pathname);
        if (!id || link.origin !== location.origin) continue;
        let scope = link;
        // Some cards have a separate overlay link and a sibling picture.
        if (!link.querySelector('img')) {
          scope = link.closest('[data-index], article, [data-product-id]');
          if (!scope || [...scope.querySelectorAll('a[href*="/product/"]')].some(a => productId(a.pathname) !== id)) continue;
        }
        for (const img of scope.querySelectorAll('img')) {
          if (img.width < 85 || img.height < 85) continue;
          if (!jobs.has(id)) {
            const start = link.pathname.split('/').slice(0,3).join('/') + '/reviews/?reviewsVariantMode=1';
            jobs.set(id, {id, start, next:start, turn:0, retryAt:0, errors:0, visible:new Set(), seen:new Set()});
          }
          found.set(img, jobs.get(id));
        }
      }
    }
    for (const [img, job] of targets) {
      if (found.get(img) === job) continue;
      observer.unobserve(img);
      job.visible.delete(img);
      img.removeAttribute('data-buyer-cover');
      img.style.removeProperty('--buyer-photo');
      targets.delete(img);
    }
    for (const [img, job] of found) {
      if (targets.has(img)) continue;
      targets.set(img, job);
      observer.observe(img);
    }
    if (jobs.size > 300) {
      const live = new Set(found.values());
      for (const [id, job] of jobs) if (!live.has(job)) jobs.delete(id);
    }
  }

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {scheduled = false; scan();}, 55);
  }
  new MutationObserver(schedule).observe(document.body, {childList:true, subtree:true, attributes:true, attributeFilter:['href','src','srcset']});
  document.addEventListener('load', schedule, true);
  window.addEventListener('resize', schedule);
  window.addEventListener('popstate', schedule);
  chrome.storage.onChanged.addListener(changes => {
    if (changes.on) { enabled = changes.on.newValue; scan(); }
  });
  chrome.storage.local.get(null).then(settings => {
    const expired = [];
    for (const [key, entry] of Object.entries(settings)) {
      if (!key.startsWith(prefix)) continue;
      if (entry?.time > Date.now() - day && photoUrl(entry.url)) cache.set(key.slice(prefix.length), entry);
      else expired.push(key);
    }
    if (expired.length) chrome.storage.local.remove(expired).catch(() => {});
    enabled = settings.on ?? true;
    scan();
  });
})();
