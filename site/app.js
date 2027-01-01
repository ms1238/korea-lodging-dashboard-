/* Dashboard logic. Data files (built by scripts/build.py):
   data/meta.json   – lists (types, 시도/시군구, centroids), build stats
   data/cube.json   – [sidoIdx, sggIdx, typeIdx, status, permitYear, count]  (national view)
   data/close.json  – [sidoIdx, sggIdx, typeIdx, closeYear, permitYear, count] (national view)
   data/pts/<si>.json – {dongs:[[읍면동…] per 시군구], ris:{"g:d":[리…]},
                         rows:[[lat, lon, type, sgg, dong, ri, status, year, closeYear, name, addr, date, closed, approx, zone, bldg, rooms,
                                (여관·여인숙 with VWorld data only:) vzone (meta.vzones index), 공시지가 원/㎡]]}
   data/tour/<si>.json – [[lat, lon, tourType, sgg, title, addr, img, contentId, lodgings≤1km, lodgings≤3km]]
   data/minbak.json – [sidoIdx, sggIdx, status, zone, bldg, count]  (외국인관광 도시민박, national view)
   data/visits.json – {q:[분기…], qdays, last, sido:[[외지인[], 외국인[]]…], sgg:[[[외지인[], 외국인[]]…]…]} (null = 자료 없음) */
(async function () {
  const initHash = new URLSearchParams(location.hash.slice(1)); // 공유 링크로 연 경우의 화면 상태
  const $ = id => document.getElementById(id);
  // VWorld 키: 저장소에는 넣지 않고 배포 워크플로가 GitHub Secret(VWORLD_KEY)으로 바꿔 넣음. 바뀌지 않았으면 용도지역 층을 쓰지 않음
  const VWORLD_KEY = (k => k.startsWith('__') ? '' : k)('__VWORLD_KEY__');
  const fmt = n => n.toLocaleString('ko-KR');
  const pct = (a, b) => b ? (a / b * 100).toFixed(1) + '%' : '-';
  const esc = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  // 배포마다 바뀌는 버전(app.js?v=…)을 데이터 요청에도 붙여 브라우저가 지난 데이터를 쓰지 않게 함
  const V = document.currentScript?.src.match(/[?&]v=([^&]+)/)?.[1];
  // 자료 파일을 못 받으면(네트워크·서버 오류, 깨진 파일) 상단에 알림. 404는 '아직 만들어지지 않은 자료'라 알리지 않음
  const FILE_LABEL = { meta: '기본 정보', cube: '숙박 집계', close: '숙박 집계', cubeq: '분기 집계', closeq: '분기 집계', minbak: '도시민박', visits: '방문자 연인원',
    arrivals: '외래객 입국', bus: '버스터미널', pts: '시설 목록', tour: '관광지', park_areas: '국립공원 경계', subway: '철도 노선', admin: '행정경계',
    food: '맛집', survival: '생존 분석', stations: '역세권', festivals: '축제', park_lodging: '국립공원 숙소', kto_index: '관광수요지수', icn: '인천공항', kac: '공항 여객', trrsrt: '법정 관광지', kto_reports_2026: '한국관광공사 보고서 참고값' };
  const loadFail = new Set();
  const failed = u => {
    const k = u.replace(/^data\//, '').split(/[/.]/)[0];
    loadFail.add(FILE_LABEL[k] || k);
    const el = $('load-fail'); if (!el) return;
    el.innerHTML = `<b>일부 자료를 불러오지 못했습니다</b> (${[...loadFail].map(esc).join(', ')}). 이 자료를 쓰는 화면은 비어 보일 수 있으며, '자료 없음'과는 다릅니다. <button class="btn" type="button" onclick="location.reload()">다시 시도</button>`;
    el.hidden = false;
  };
  const getJSON = (u, fb) => fetch(V ? `${u}?v=${V}` : u).then(r => { if (r.ok) return r.json(); if (r.status !== 404) failed(u); return fb; }).catch(() => { failed(u); return fb; });
  const [meta, cube, close, minbak, visits, arrivals, cubeq, closeq] = await Promise.all([getJSON('data/meta.json'), getJSON('data/cube.json', []), getJSON('data/close.json', []),
    getJSON('data/minbak.json', []), getJSON('data/visits.json', null), getJSON('data/arrivals.json', null), getJSON('data/cubeq.json', []), getJSON('data/closeq.json', [])]);
  const IND = await getJSON('indicators.json', { list: [], notes: {}, tiers: {}, areas: [] });  // 종합 지표 정의(codebook.html과 함께 씀)
  if (!meta) return;  // 기본 정보 없이는 화면을 그릴 수 없음(알림만 남김)
  const T = meta.types, CATS = meta.categories, S = meta.sido, ST = meta.status;
  const busData = getJSON('data/bus.json', null);  // 지도 레이어와 대중교통 탭의 터미널이 함께 씀
  const catOf = T.map(t => CATS.indexOf(t.cat));
  const col = c => css('--c' + c);
  const STC = ['var(--ok)', 'var(--pause)', 'var(--closed)'];
  const TOUR = meta.tour || { types: [], counts: [] };
  const TOUR_COL = ['#c4153c', '#8a4fb0', '#0e9aa7'];
  const yNow = new Date().getFullYear();

  const TL0 = 1990;
  const state = { sido: -1, sgg: -1, dong: -1, ri: -1, status: 0, types: new Set(T.map((_, i) => i)), tour: new Set([0]), tl: { mode: 'off', year: yNow }, sup: meta.visitors ? 'out' : 'tour', cmp: [], vt: { per: 'y', kind: '0' }, grp: -1, per: 'y' };
  let D = null; // detail file of the selected 시도, or the merged rows of the 합쳐 보기 regions
  let Dbase = null; // detail file of the selected 시도 (kept while D holds merged rows)
  const csvStore = {}; // CSV 내려받기용: id -> [머리글, 행들]
  let U = null; // 합쳐 보기: {regs:[{si, gi}], names} — 비교 목록의 지역을 하나로 묶어 숙박업 현황에 적용
  const detailCache = {}, tourCache = {};
  const loadDetail = si => (detailCache[si] ||= getJSON(`data/pts/${si}.json`, { dongs: [], ris: {}, rows: [] }));
  const loadTour = si => (tourCache[si] ||= getJSON(`data/tour/${si}.json`, []));
  $('updated').textContent = `마지막 갱신 ${meta.updated}.`;

  /* ---------- region dropdowns: 광역 → 기초 → 읍면동 → 리 ---------- */
  const level = () => U ? 1 : state.sido < 0 ? 0 : state.sgg < 0 ? 1 : state.dong < 0 ? 2 : state.ri < 0 ? 3 : 4;
  const dongList = () => (D && state.sgg >= 0) ? D.dongs[state.sgg] || [] : [];
  const riList = () => (D && state.dong >= 0) ? D.ris[`${state.sgg}:${state.dong}`] || [] : [];
  const opts = (sel, list, all) => { sel.innerHTML = `<option value="-1">${all}</option>` + list.map((n, i) => `<option value="${i}">${esc(n)}</option>`).join(''); sel.disabled = !list.length; };
  function fillBelow(from) {
    if (from <= 1) {
      opts($('f-sgg'), state.sido < 0 ? [] : S[state.sido].sgg, '전체');
      const gs = state.sido < 0 ? [] : S[state.sido].groups || [];
      $('f-sgg').options[0].insertAdjacentHTML('afterend', gs.map((g, k) => `<option value="g${k}">${esc(g.name)} (${g.gis.map(i => S[state.sido].sgg[i]).join('·')} 합계)</option>`).join(''));
    }
    if (from <= 2) opts($('f-dong'), dongList(), '전체');
    if (from <= 3) opts($('f-ri'), riList(), '전체');
  }
  $('f-sido').insertAdjacentHTML('beforeend', S.map((s, i) => `<option value="${i}">${esc(s.name)}</option>`).join(''));
  async function setSido(i) {
    state.sido = i; state.sgg = state.dong = state.ri = -1; state.grp = -1;
    const d = i < 0 ? null : await loadDetail(i);
    if (state.sido !== i) return;
    Dbase = d;
    if (U && !unionOn()) U = null;
    if (!U) D = d;
    $('f-sido').value = i; fillBelow(1); update(true);
  }
  function setSgg(i) {
    if (state.grp >= 0) { state.grp = -1; if (U && !unionOn()) { U = null; D = Dbase; } }
    state.sgg = i; state.dong = state.ri = -1; $('f-sgg').value = i; fillBelow(2); update(true); }
  function setDong(i) { state.dong = i; state.ri = -1; $('f-dong').value = i; fillBelow(3); update(true); }
  function setRi(i) { state.ri = i; $('f-ri').value = i; update(true); }
  $('f-sido').onchange = e => setSido(+e.target.value);
  $('f-sgg').onchange = e => e.target.value[0] === 'g' ? setGroup(+e.target.value.slice(1)) : setSgg(+e.target.value);
  async function setGroup(k) { // 묶음(예: 광주시)을 합쳐 보기와 같은 방식으로 보여줍니다
    state.sgg = state.dong = state.ri = -1; state.grp = k;
    $('f-sgg').value = 'g' + k; fillBelow(2);
    await applyUnion();
  }
  $('f-dong').onchange = e => setDong(+e.target.value);
  $('f-ri').onchange = e => setRi(+e.target.value);
  $('f-status').onchange = e => { state.status = +e.target.value; update(false); };
  // 휴대폰에서 접어 둔 필터(읍·면·동, 리, 영업 상태) 중 고른 것이 있으면 버튼에 개수 표시
  const syncMore = () => { const n = (state.dong >= 0) + (state.ri >= 0) + (state.status !== 0); $('f-more').textContent = `상세 필터${n ? ` (${n})` : ''} ${$('f-more').getAttribute('aria-expanded') === 'true' ? '▴' : '▾'}`; };
  $('f-more').onclick = () => { const open = document.querySelector('.controls').classList.toggle('more'); $('f-more').setAttribute('aria-expanded', String(open)); syncMore(); };
  fillBelow(1);

  function regionName() {
    if (U && U.label) return U.label;
    if (U) return U.names.length > 3 ? `${U.names.slice(0, 3).join(', ')} 외 ${U.names.length - 3}곳` : U.names.join(', ');
    if (state.sido < 0) return '전국';
    const p = [S[state.sido].name];
    if (state.sgg >= 0) p.push(S[state.sido].sgg[state.sgg]);
    if (state.dong >= 0) p.push(dongList()[state.dong]);
    if (state.ri >= 0) p.push(riList()[state.ri]);
    return p.join(' ');
  }
  function childNames() {
    switch (level()) {
      case 0: return S.map(s => s.name);
      case 1: return U ? U.names : S[state.sido].sgg;
      case 2: return dongList();
      case 3: return riList();
      default: return [];
    }
  }
  const childLabel = () => U ? (U.label ? '기초' : '선택 지역') : ['광역', '기초', '읍·면·동', '리', ''][level()];

  /* ---------- type filter ---------- */
  // 대분류 체크박스로 한 번에 켜고 끄며, 소분류는 ▸ 를 눌러 펼칩니다.
  const catTypes = CATS.map((_, ci) => T.map((_, i) => i).filter(i => catOf[i] === ci));
  $('typelist').innerHTML = CATS.map((c, ci) => {
    const items = catTypes[ci];
    if (!items.length) return '';
    return `<div class="chk cathead"><input type="checkbox" id="c${ci}" data-c="${ci}" checked><label for="c${ci}"><span class="sw" style="background:var(--c${ci})"></span>${esc(c)}</label><span class="n" id="cn${ci}"></span>`
      + (items.length > 1 ? `<button class="fold" data-f="${ci}" aria-expanded="false" aria-label="${esc(c)} 소분류 펼치기">▸</button>` : '<span></span>') + '</div>'
      + `<div class="subtypes" id="sub${ci}" hidden>` + items.map(i =>
        `<div class="chk"><input type="checkbox" id="t${i}" data-i="${i}" checked><label for="t${i}">${esc(T[i].name)}</label><span class="n" id="tn${i}"></span></div>`).join('') + '</div>';
  }).join('');
  function syncTypeBoxes() {
    T.forEach((_, i) => { $('t' + i).checked = state.types.has(i); });
    catTypes.forEach((items, ci) => { const box = $('c' + ci); if (!box) return; const n = items.filter(i => state.types.has(i)).length;
      box.checked = n === items.length; box.indeterminate = n > 0 && n < items.length; });
  }
  $('typelist').addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.c != null) for (const i of catTypes[+t.dataset.c]) t.checked ? state.types.add(i) : state.types.delete(i);
    else { const i = +t.dataset.i; t.checked ? state.types.add(i) : state.types.delete(i); }
    syncTypeBoxes(); update(false);
  });
  $('typelist').addEventListener('click', e => {
    const b = e.target.closest('button.fold'); if (!b) return;
    const sub = $('sub' + b.dataset.f), open = sub.hidden;
    sub.hidden = !open; b.textContent = open ? '▾' : '▸'; b.setAttribute('aria-expanded', String(open));
  });
  $('t-all').onclick = () => { T.forEach((_, i) => state.types.add(i)); syncTypeBoxes(); update(false); };
  $('t-none').onclick = () => { state.types.clear(); syncTypeBoxes(); update(false); };

  /* ---------- aggregation ----------
     scanOpen(fn(type, status, year, child, weight)), scanClose(fn(type, closeYear, child, weight)) */
  const inDetail = r => U || (state.sgg < 0 || r[3] === state.sgg) && (state.dong < 0 || r[4] === state.dong) && (state.ri < 0 || r[5] === state.ri);
  const childOfRow = r => [null, r[3], r[4], r[5], null][level()];
  function scanOpen(fn) {
    if (!D) { for (const r of cube) fn(r[2], r[3], r[4], r[0], r[5]); return; }
    for (const r of D.rows) if (inDetail(r)) fn(r[2], r[6], r[7], childOfRow(r), 1);
  }
  function scanClose(fn) {
    if (!D) { for (const r of close) fn(r[2], r[3], r[0], r[5]); return; }
    for (const r of D.rows) if (r[8] && inDetail(r)) fn(r[2], r[8], childOfRow(r), 1);
  }
  /* 기간: 연도별(최근 20년) 또는 분기별(최근 5년). 분기 키 = 연도*10 + 분기 (예: 20243) */
  const curQ = Math.ceil((new Date().getMonth() + 1) / 3);
  function periods() {
    const keys = [];
    if (state.per === 'q') { for (let y = yNow - 4; y <= yNow; y++) for (let q = 1; q <= 4; q++) if (y < yNow || q <= curQ) keys.push(y * 10 + q); }
    else for (let y = yNow - 19; y <= yNow; y++) keys.push(y);
    const q = state.per === 'q', last = keys[keys.length - 1];
    return { keys, q, label: k => q ? `${String(k).slice(2, 4)}Q${k % 10}` : String(k), title: k => q ? `${Math.floor(k / 10)}년 ${k % 10}분기` : `${k}년`,
      partial: k => k === last, span: q ? '최근 5년 · 분기별' : '최근 20년' };
  }
  const qk = d => d && d.length >= 7 ? +d.slice(0, 4) * 10 + Math.ceil(+d.slice(5, 7) / 3) : 0;
  function scanQ(open, closed) { // 분기별 인허가·폐업 (전국 보기는 cubeq/closeq, 지역을 고르면 상세 행의 날짜)
    if (!D) { for (const r of cubeq) open(r[2], r[3], r[4], r[5]); for (const r of closeq) closed(r[2], r[3], r[4]); return; }
    for (const r of D.rows) if (inDetail(r)) { open(r[2], r[6], qk(r[11]), 1); if (r[6] === 2 && r[12]) closed(r[2], qk(r[12]), 1); }
  }
  function agg() {
    const a = { total: 0, byType: T.map(() => 0), allType: T.map(() => 0), byYear: {}, byArea: {}, st: [0, 0, 0],
      stType: T.map(() => [0, 0, 0]), stArea: {}, openY: {}, closeY: {}, areaType: {}, areaYear: {} };
    scanOpen((t, s, y, ch, w) => {
      const okS = state.status < 0 || s === state.status;
      if (okS) a.allType[t] += w;
      if (!state.types.has(t)) return;
      a.st[s] += w; a.stType[t][s] += w;
      if (ch != null && ch >= 0) (a.stArea[ch] ||= [0, 0, 0])[s] += w;
      if (y) a.openY[y] = (a.openY[y] || 0) + w;
      if (!okS) return;
      a.total += w; a.byType[t] += w;
      if (ch != null && ch >= 0) {
        a.byArea[ch] = (a.byArea[ch] || 0) + w;
        (a.areaType[ch] ||= T.map(() => 0))[t] += w;
        if (y) { const ay = a.areaYear[ch] ||= {}; ay[y] = (ay[y] || 0) + w; }
      }
      if (y) (a.byYear[y] ||= CATS.map(() => 0))[catOf[t]] += w;
    });
    scanClose((t, cy, ch, w) => { if (state.types.has(t)) a.closeY[cy] = (a.closeY[cy] || 0) + w; });
    // 차트용 기간별 값: 연도별이면 위 값을 그대로, 분기별이면 따로 셈
    a.byP = a.byYear; a.openP = a.openY; a.closeP = a.closeY;
    if (state.per === 'q') {
      a.byP = {}; a.openP = {}; a.closeP = {};
      scanQ((t, s, k, w) => { if (!state.types.has(t) || !k) return; a.openP[k] = (a.openP[k] || 0) + w;
        if (state.status < 0 || s === state.status) (a.byP[k] ||= CATS.map(() => 0))[catOf[t]] += w; },
      (t, k, w) => { if (state.types.has(t) && k) a.closeP[k] = (a.closeP[k] || 0) + w; });
    }
    return a;
  }
  const natType = () => { const b = T.map(() => 0); let n = 0; for (const r of cube) if (state.status < 0 || r[3] === state.status) { b[r[2]] += r[5]; n += r[5]; } return [b, n]; };

  /* ---------- map ---------- */
  await window.mapLibReady;  // index.html이 따로 받는 지도 라이브러리(최대 8초)
  if (typeof maplibregl === 'undefined') $('map').innerHTML = '<p class="note" style="padding:16px">지도 라이브러리를 불러오지 못했습니다. 새로고침해 주세요.</p>';
  // 지도 점 색: 업종(기본) 또는 업력(인허가 후 지난 햇수, 객실·노후도 카드와 같은 구간). 업력 미상은 회색
  let ptColor = 'type';
  const ptPaint = () => ptColor === 'age'
    ? ['case', ['<', ['get', 'age'], 0], '#b0b7c0', ['step', ['get', 'age'], AGE_COLS[0], 10, AGE_COLS[1], 20, AGE_COLS[2], 30, AGE_COLS[3]]]
    : ['match', ['get', 'c'], ...CATS.flatMap((_, i) => [i, col(i)]), '#888'];
  const AGE_COLS = ['#a1d99b', '#fdd49e', '#fc8d59', '#d7301f'];
  $('pt-color').addEventListener('click', e => {
    const b = e.target.closest('button[data-v]'); if (!b) return;
    ptColor = b.dataset.v;
    document.querySelectorAll('#pt-color button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    $('pt-age-legend').hidden = ptColor !== 'age';
    if (mapReady && map.getLayer('pts')) map.setPaintProperty('pts', 'circle-color', ptPaint());
  });
  const map = typeof maplibregl === 'undefined' ? null : new maplibregl.Map({
    container: 'map', style: 'https://tiles.openfreemap.org/styles/positron', center: [127.8, 36.2], zoom: 5.6, attributionControl: { compact: true } });
  let mapReady = false, radiusOn = false;  // radiusOn: 반경 분석 모드(지도 클릭 = 반경 숙소 세기)
  const empty = { type: 'FeatureCollection', features: [] };
  if (map) {
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.on('load', () => {
      mapReady = true;
      const dem = { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 14,
        attribution: '지형: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank">AWS Terrain Tiles</a>' };
      map.addSource('dem', dem);
      map.addSource('dem3d', { ...dem, attribution: undefined });
      const firstSymbol = (map.getStyle().layers.find(l => l.type === 'symbol') || {}).id;
      map.addLayer({ id: 'hillshade', type: 'hillshade', source: 'dem', paint: {
        'hillshade-exaggeration': .5, 'hillshade-shadow-color': '#46525c', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#5b6b5a' } }, firstSymbol);
      // 국립공원 경계: OpenStreetMap(build.py → park_areas.json). 금정산은 지정 도면을 따라 그린 근사 경계
      const font = (map.getStyle().layers.find(l => l.layout && l.layout['text-font']) || {}).layout?.['text-font'] || ['Noto Sans Regular'];
      map.addSource('park-areas', { type: 'geojson', data: empty });
      getJSON('data/park_areas.json', null).then(g => { if (!g) return; map.getSource('park-areas').setData(g);
        $('n-park').textContent = g.features.filter(f => f.geometry.type === 'Point').length + '곳'; });
      map.addLayer({ id: 'park-fill', type: 'fill', source: 'park-areas', paint: { 'fill-color': '#2e7d32', 'fill-opacity': .3 } }, firstSymbol);
      map.addLayer({ id: 'park-line', type: 'line', source: 'park-areas', paint: { 'line-color': '#1b5e20', 'line-opacity': .9,
        'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.2, 12, 2.6] } }, firstSymbol);
      map.addLayer({ id: 'park-sel', type: 'line', source: 'park-areas', filter: ['==', ['get', 'park'], ''], layout: { visibility: 'none' },
        paint: { 'line-color': '#0b3d0b', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 2.5, 12, 4.5] } }, firstSymbol);  // 국립공원 탭에서 고른 공원
      map.addLayer({ id: 'park-label', type: 'symbol', source: 'park-areas', minzoom: 7, filter: ['==', ['geometry-type'], 'Point'], layout: { 'text-field': ['get', 'park'], 'text-font': font, 'text-size': 12 },
        paint: { 'text-color': '#1b5e20', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });
      // 교통시설 아이콘: 네모(철도역 = 보라, 공항 = 남색)
      const square = (fill, px) => {
        const c = document.createElement('canvas'); c.width = c.height = px; const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, px, px); g.fillStyle = fill; g.fillRect(2, 2, px - 4, px - 4);
        return g.getImageData(0, 0, px, px);
      };
      map.addImage('sq-rail', square('#8e44ad', 20), { pixelRatio: 2 });
      map.addImage('sq-air', square('#1f3a93', 28), { pixelRatio: 2 });
      const nm = ['coalesce', ['get', 'name:ko'], ['get', 'name']];
      // 교통: 배경지도 벡터 타일(OpenMapTiles 스키마)의 공항·철도
      const vec = Object.entries(map.getStyle().sources).find(([, v]) => v.type === 'vector')?.[0];
      if (vec) {
        map.addLayer({ id: 'rail-line', type: 'line', source: vec, 'source-layer': 'transportation',
          filter: ['all', ['match', ['get', 'class'], ['rail', 'transit'], true, false], ['!', ['has', 'service']]],
          paint: { 'line-color': '#5d6d7e', 'line-opacity': .55, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, .6, 12, 2] } }, firstSymbol);
        // 역 이름은 11레벨부터(그 아래는 네모만). 출입구는 제외
        map.addLayer({ id: 'rail-st', type: 'symbol', source: vec, 'source-layer': 'poi', minzoom: 9,
          filter: ['all', ['==', ['get', 'class'], 'railway'], ['!', ['match', ['get', 'subclass'], ['subway_entrance', 'train_station_entrance'], true, false]]],
          layout: { 'icon-image': 'sq-rail', 'icon-size': ['interpolate', ['linear'], ['zoom'], 9, .8, 14, 1.2], 'icon-allow-overlap': true,
            'text-field': ['step', ['zoom'], '', 11, nm], 'text-font': font, 'text-size': 11, 'text-offset': [0, .9], 'text-anchor': 'top', 'text-optional': true },
          paint: { 'text-color': '#5b2c6f', 'text-halo-color': '#fff', 'text-halo-width': 1.4 } });
        map.addLayer({ id: 'airports', type: 'symbol', source: vec, 'source-layer': 'aerodrome_label', filter: ['has', 'iata'],
          layout: { 'icon-image': 'sq-air', 'icon-allow-overlap': true, 'text-field': nm, 'text-font': font, 'text-size': 12,
            'text-offset': [0, 1], 'text-anchor': 'top', 'text-optional': true },
          paint: { 'text-color': '#1f3a93', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });
      }
      // 지하철·경전철·광역철도: OpenStreetMap 노선 관계의 공식 색, KTX(k=1)는 짙은 점선(build.py → subway.json). 있으면 배경지도의 도시철도 선은 숨김
      map.addSource('subway', { type: 'geojson', data: empty });
      map.addLayer({ id: 'ktx', type: 'line', source: 'subway', filter: ['==', ['get', 'k'], 1], layout: { 'line-join': 'round' },
        paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.6, 11, 3, 15, 5], 'line-dasharray': [2.2, 1.2], 'line-opacity': .85 } }, firstSymbol);
      map.addLayer({ id: 'subway', type: 'line', source: 'subway', filter: ['!=', ['get', 'k'], 1], layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.2, 11, 2.6, 15, 5], 'line-opacity': .9 } }, firstSymbol);
      getJSON('data/subway.json', null).then(g => {
        if (!g || !g.features.length) return;
        map.getSource('subway').setData(g);
        if (map.getLayer('rail-line')) map.setFilter('rail-line', ['all', ['==', ['get', 'class'], 'rail'], ['!', ['has', 'service']]]);
      });
      // 용도지역(VWorld WMS, 도시지역 주거·상업·공업·녹지): 키는 배포할 때 GitHub Secret에서 채움(키가 없으면 체크 칸을 숨김).
      // VWorld는 CORS 헤더를 주지 않아 지도 엔진(WebGL) 타일로는 그릴 수 없으므로, 지도 위에 화면 크기 그림 한 장을 겹치고
      // 이동이 끝날 때마다 다시 받음(회전·기울임 중에는 어긋나므로 숨김)
      if (VWORLD_KEY) {
        const wms = 'https://api.vworld.kr/req/wms?service=WMS&request=GetMap&version=1.3.0&layers=lt_c_uq111&styles=lt_c_uq111&crs=EPSG:3857'
          + `&format=image/png&transparent=true&key=${VWORLD_KEY}&domain=${encodeURIComponent(location.origin + location.pathname)}`;
        const img = Object.assign(document.createElement('img'), { className: 'zone-img', alt: '', hidden: true, referrerPolicy: 'no-referrer' });
        map.getContainer().appendChild(img);
        const merc = (lng, lat) => [lng * 6378137 * Math.PI / 180, Math.log(Math.tan((90 + lat) * Math.PI / 360)) * 6378137];
        const zoneSt = t => { $('zone-st').textContent = t; $('zone-st').hidden = !t; };  // 상태 문구(보이지 않을 때 이유를 알 수 있게)
        const zoneDraw = () => {
          img.hidden = true;
          if (!$('ck-zone').checked) return zoneSt('');
          if (map.getZoom() < 12) return zoneSt(`지도를 더 확대하면 나옵니다(지금 확대 수준 ${map.getZoom().toFixed(1)}, 12 이상에서 표시).`);
          if (Math.abs(map.getBearing()) > .5 || map.getPitch() > .5) return zoneSt('지도를 회전하거나 기울이면 숨깁니다. 북쪽이 위로 오게 되돌려 주세요.');
          const c = map.getCanvas(), k = Math.min(1, 1024 / Math.max(c.clientWidth, c.clientHeight)), b = map.getBounds();
          const [x0, y0] = merc(b.getWest(), b.getSouth()), [x1, y1] = merc(b.getEast(), b.getNorth());
          zoneSt('용도지역을 불러오는 중…');
          img.onload = () => { img.hidden = !$('ck-zone').checked; zoneSt(''); };
          img.onerror = () => { zoneSt('VWorld에서 용도지역 그림을 받지 못했습니다(인증키 권한·등록 도메인 또는 해외 접속 차단). ');
            // 같은 요청을 새 탭에서 열면 VWorld의 오류 문구가 보임(키는 이미 페이지 안에 있음)
            $('zone-st').insertAdjacentHTML('beforeend', `<a href="${esc(img.src)}" target="_blank" rel="noreferrer">VWorld 응답 직접 보기</a>`); };
          img.src = `${wms}&bbox=${x0},${y0},${x1},${y1}&width=${Math.round(c.clientWidth * k)}&height=${Math.round(c.clientHeight * k)}`;
        };
        map.on('movestart', () => { img.hidden = true; });
        map.on('moveend', zoneDraw);
        $('ck-zone').onchange = zoneDraw;
        $('zone-wrap').hidden = $('zone-note').hidden = false;
      }
      // 인구감소지역(주황)·관심지역(노랑): 켜면 행정경계 파일(admin/<si>.json)을 불러와 칠함
      map.addSource('decl', { type: 'geojson', data: empty });
      map.addLayer({ id: 'decl-fill', type: 'fill', source: 'decl', filter: ['==', ['geometry-type'], 'Polygon'], layout: { visibility: 'none' },
        paint: { 'fill-color': ['match', ['get', 'd'], 1, '#d35400', '#f1c40f'], 'fill-opacity': .25 } }, firstSymbol);
      map.addLayer({ id: 'decl-line', type: 'line', source: 'decl', layout: { visibility: 'none' },
        paint: { 'line-color': ['match', ['get', 'd'], 1, '#a04000', '#b7950b'], 'line-width': 1.2 } }, firstSymbol);
      $('n-decl').textContent = S.reduce((a, sd) => a + (sd.decl || []).filter(x => x === 1).length, 0) + '곳';
      let declLoaded = false;
      $('ck-decl').onchange = async () => {
        const on = $('ck-decl').checked;
        ['decl-fill', 'decl-line'].forEach(l => map.setLayoutProperty(l, 'visibility', on ? 'visible' : 'none'));
        if (!on || declLoaded) return;
        declLoaded = true;
        const feats = [];
        await Promise.all(S.map(async (sd, si) => {
          if (!(sd.decl || []).some(x => x)) return;
          const a = await (adminCache[si] ||= getJSON(`data/admin/${si}.json`, null));
          (sd.decl || []).forEach((d, gi) => { if (d && a && a.sgg[gi]) for (const l of a.sgg[gi]) {
            const closed = l.length > 3 && l[0][0] === l[l.length - 1][0] && l[0][1] === l[l.length - 1][1];
            feats.push({ type: 'Feature', properties: { d, si, gi }, geometry: closed ? { type: 'Polygon', coordinates: [l] } : { type: 'LineString', coordinates: l } }); } });
        }));
        map.getSource('decl').setData({ type: 'FeatureCollection', features: feats });
      };
      map.on('click', 'decl-fill', e => { if (radiusOn) return;
        if (map.queryRenderedFeatures(e.point, { layers: ['pts', 'areas', 'tour', 'fest', 'food0', 'food1', 'bus0', 'bus1'].filter(l => map.getLayer(l)) }).length) return;
        const p = e.features[0].properties, r = { si: p.si, gi: p.gi };
        new maplibregl.Popup({ maxWidth: '240px' }).setLngLat(e.lngLat).setHTML(`<b>${esc(regLabel(r))}</b><br>${p.d === 1 ? '인구감소지역' : '인구감소관심지역'}${(S[r.si].declp || []).includes(r.gi) ? ' · 인구활력 플러스' : ''}<br><small>행정안전부 2026.10.7 지정</small>`).addTo(map);
      });
      // 시군구 색칠(최근 1년 순증률 / 노후 숙박 비중): 고르면 행정경계 파일을 모두 불러와 칠함
      map.addSource('choro', { type: 'geojson', data: empty });
      map.addLayer({ id: 'choro-fill', type: 'fill', source: 'choro', layout: { visibility: 'none' }, paint: { 'fill-color': ['get', 'c'], 'fill-opacity': .6 } }, firstSymbol);
      map.addLayer({ id: 'choro-line', type: 'line', source: 'choro', layout: { visibility: 'none' }, paint: { 'line-color': '#ffffff', 'line-width': .6 } }, firstSymbol);
      $('choro-mode').onchange = renderChoro;
      map.on('click', 'choro-fill', e => { if (radiusOn) return;
        if (map.queryRenderedFeatures(e.point, { layers: ['pts', 'areas', 'tour', 'fest', 'food0', 'food1', 'bus0', 'bus1'].filter(l => map.getLayer(l)) }).length) return;
        const p = e.features[0].properties, x = r12Of(p.si, p.gi), [n, o, o3] = oldOf(p.si, p.gi), nr = netRate(x);
        const ty = (S[p.si].typ || [])[p.gi], tyLine = $('choro-mode').value === 'typ' && ty != null ? `유형: ${esc(meta.typology.types[ty].name)}<br>` : '';
        new maplibregl.Popup({ maxWidth: '260px' }).setLngLat(e.lngLat).setHTML(`<b>${esc(regLabel({ si: p.si, gi: p.gi }))}</b><br>${tyLine}최근 1년 신규 ${fmt(x.nw)} · 폐업 ${fmt(x.cl)} · 순증률 ${nr == null ? '-' : pct1(nr)}<br>여관·여인숙 ${fmt(n)}곳 중 20년 이상 ${n ? Math.round(o / n * 100) + '%' : '-'} · 30년 이상 ${n ? Math.round(o3 / n * 100) + '%' : '-'}`).addTo(map);
      });
      // 고른 지역의 행정구역 경계(흰 테두리 위 진한 선)
      map.addSource('admin', { type: 'geojson', data: empty, attribution: '행정경계: 통계청 SGIS · <a href="https://github.com/vuski/admdongkor" target="_blank">admdongkor</a> (CC BY 4.0)' });
      map.addLayer({ id: 'admin-casing', type: 'line', source: 'admin', layout: { 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-opacity': .85,
        'line-width': ['interpolate', ['linear'], ['zoom'], 6, 4.5, 12, 7] } });
      map.addLayer({ id: 'admin-line', type: 'line', source: 'admin', layout: { 'line-join': 'round' }, paint: { 'line-color': '#1f2d3d',
        'line-width': ['interpolate', ['linear'], ['zoom'], 6, 2, 12, 3.5] } });
      map.addSource('areas', { type: 'geojson', data: empty });
      map.addLayer({ id: 'areas', type: 'circle', source: 'areas', paint: {
        'circle-radius': ['interpolate', ['linear'], ['sqrt', ['get', 'n']], 0, 0, 10, 6, 60, 26],
        'circle-color': '#2a78d6', 'circle-opacity': .45, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 } });
      map.addSource('pts', { type: 'geojson', data: empty });
      map.addLayer({ id: 'pts', type: 'circle', source: 'pts', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 2.2, 11, 3.6, 15, 6],
        'circle-color': ptPaint(),
        'circle-opacity': .85, 'circle-stroke-color': '#fff', 'circle-stroke-width': .6 } });
      // 역세권 반경(대중교통 탭에서 고른 역)
      map.addSource('stn-ring', { type: 'geojson', data: empty });
      map.addLayer({ id: 'stn-ring', type: 'line', source: 'stn-ring', filter: ['==', ['geometry-type'], 'LineString'],
        paint: { 'line-color': '#8e44ad', 'line-width': 1.6, 'line-dasharray': [3, 2] } });
      map.addLayer({ id: 'stn-ring-label', type: 'symbol', source: 'stn-ring', filter: ['==', ['geometry-type'], 'Point'],
        layout: { 'text-field': ['get', 'l'], 'text-font': font, 'text-size': 11, 'text-anchor': 'bottom' },
        paint: { 'text-color': '#5b2c6f', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });
      map.addSource('tour', { type: 'geojson', data: empty });
      map.addLayer({ id: 'tour', type: 'circle', source: 'tour', paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 3, 12, 5, 15, 7], 'circle-color': '#ffffff', 'circle-stroke-width': 2,
        'circle-stroke-color': ['match', ['get', 't'], ...TOUR_COL.flatMap((c, i) => [i, c]), '#333'] } });
      // 축제 위치(축제 탭에서만): 별, 진행 중 = 빨강, 예정 = 주황, 끝남 = 회색
      const star = (fill, px) => {
        const c = document.createElement('canvas'); c.width = c.height = px; const g = c.getContext('2d'), r = px / 2;
        g.beginPath(); for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5, d = k % 2 ? r * .45 : r - 1.5; g.lineTo(r + d * Math.cos(a), r + d * Math.sin(a)); }
        g.closePath(); g.fillStyle = fill; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
        return g.getImageData(0, 0, px, px);
      };
      ['#c0392b', '#e67e22', '#7f8c8d'].forEach((c, k) => map.addImage('star' + k, star(c, 64), { pixelRatio: 2 }));
      map.addSource('fest', { type: 'geojson', data: empty });
      map.addLayer({ id: 'fest', type: 'symbol', source: 'fest', layout: { visibility: tab === 'festival' ? 'visible' : 'none',
        'icon-image': ['concat', 'star', ['to-string', ['get', 's']]], 'icon-allow-overlap': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 6, .55, 12, 1] } });
      // 법정 관광지·관광단지(관광지·단지 탭에서만): 보라 육각형, 관광단지는 진하게
      const hexa = (fill, px) => {
        const c = document.createElement('canvas'); c.width = c.height = px; const g = c.getContext('2d'), r = px / 2;
        g.beginPath(); for (let k = 0; k < 6; k++) { const a = Math.PI / 6 + k * Math.PI / 3; g.lineTo(r + (r - 2) * Math.cos(a), r + (r - 2) * Math.sin(a)); }
        g.closePath(); g.fillStyle = fill; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
        return g.getImageData(0, 0, px, px);
      };
      ['#b39ddb', '#5e35b1'].forEach((c, k) => map.addImage('hexa' + k, hexa(c, 40), { pixelRatio: 2 }));
      map.addSource('trr', { type: 'geojson', data: empty });
      map.addLayer({ id: 'trr', type: 'symbol', source: 'trr', layout: { visibility: tab === 'tourist' ? 'visible' : 'none',
        'icon-image': ['concat', 'hexa', ['to-string', ['get', 'k']]], 'icon-allow-overlap': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 6, .6, 12, 1] } });
      map.on('click', 'trr', e => { if (radiusOn) return;
        const i = e.features[0].properties.i, t = TRR.t[i];
        pop(e.lngLat, `<b>${esc(t[2])}</b><br>${t[3] ? '관광단지' : '관광지'}${t[7] ? ` · ${esc(t[7].slice(0, 4))}년 지정` : ''}${t[6] ? ` · 수용인원 ${fmt(t[6])}명` : ''}<br>반경 3km 영업 숙소 ${fmt(trrCount(t, 1))}곳 · 객실 ${fmt(t[10][1])}실<br><small>출처: 전국관광지정보표준데이터</small>`);
        trrSel = i; if ($('trr-sel').querySelector(`option[value="${i}"]`)) { $('trr-sel').value = String(i); renderTrrOne(); }
      });
      map.on('mouseenter', 'trr', () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', 'trr', () => { map.getCanvas().style.cursor = ''; });
      setTrrMap();
      map.on('click', 'fest', e => { if (radiusOn) return;
        const i = e.features[0].properties.i, f = FEST.f[i];
        pop(e.lngLat, `${f[7] ? `<img src="${esc(f[7])}" alt="" style="width:100%;border-radius:4px;margin-bottom:6px">` : ''}<b>${esc(f[2])}</b><br>${edSpan(f[5].at(-1))} · ${FST[festState(f)]}<br>${esc(f[6])}<br>영업 숙소 반경 1km ${fmt(festCount(f, 1))}곳 · 3km ${fmt(festCount(f, 2))}곳<br><small>출처: 한국관광공사 TourAPI</small>`);
        fSel = i; $('fest-sel').value = String(i); renderFestOne();
      });
      // 맛집: 백년가게(자주색) 전국 보기부터, 모범음식점(노랑)은 많아서 12레벨부터 (build.py → food.json, 일반음식점 인허가 좌표)
      map.addSource('food', { type: 'geojson', data: empty });
      // 숙박시설(동그라미)과 헷갈리지 않게 숙소 점보다 조금 작은 세모로
      const tri = (fill, px) => {
        const c = document.createElement('canvas'); c.width = c.height = px; const g = c.getContext('2d');
        g.beginPath(); g.moveTo(px / 2, 2); g.lineTo(px - 2, px - 3); g.lineTo(2, px - 3); g.closePath();
        g.fillStyle = fill; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
        return g.getImageData(0, 0, px, px);
      };
      for (const [k, col, minzoom] of [[0, '#d4a017', 12], [1, '#8e2c48', 6]]) {
        map.addImage('tri' + k, tri(col, 24), { pixelRatio: 2 });
        map.addLayer({ id: 'food' + k, type: 'symbol', source: 'food', minzoom, filter: ['==', ['get', 'k'], k],
          layout: { 'icon-image': 'tri' + k, 'icon-allow-overlap': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 6, .6, 12, .95, 16, 1.2] } });
      }
      getJSON('data/food.json', null).then(rows => {
        if (!rows || !rows.length) { $('food-note').textContent = '맛집 위치 자료가 아직 없습니다. 일반음식점 인허가와 맞추는 중이라 며칠에 걸쳐 채워집니다.'; return; }
        map.getSource('food').setData({ type: 'FeatureCollection', features: rows.map(r => ({ type: 'Feature', properties: { k: r[2], n: r[3], a: r[4], m: r[5], t: r[6] },
          geometry: { type: 'Point', coordinates: [r[1], r[0]] } })) });
        [0, 1].forEach(k => { $('n-food' + k).textContent = fmt(rows.filter(r => r[2] === k).length) + '곳'; });
      });
      for (const k of [0, 1]) map.on('click', 'food' + k, e => { if (radiusOn) return; const p = e.features[0].properties;
        pop(e.lngLat, `<b>${esc(p.n)}</b><br>${k ? '백년가게' : '모범음식점'}${p.m ? ' · ' + esc(p.m) : ''}<br>${esc(p.a)}${p.t ? '<br>' + esc(p.t) : ''}<br><small>출처: ${k ? '소상공인시장진흥공단' : '행정안전부'} · 위치는 일반음식점 인허가 좌표</small>`); });
      // 버스터미널(진한 청록 마름모, 전국 보기부터)과 시외버스 정류장(옅은 마름모, 9레벨부터) (build.py → bus.json, OpenStreetMap)
      map.addSource('bus', { type: 'geojson', data: empty });
      const dia = (fill, px) => {
        const c = document.createElement('canvas'); c.width = c.height = px; const g = c.getContext('2d'), r = px / 2;
        g.beginPath(); g.moveTo(r, 2); g.lineTo(px - 2, r); g.lineTo(r, px - 2); g.lineTo(2, r); g.closePath();
        g.fillStyle = fill; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
        return g.getImageData(0, 0, px, px);
      };
      for (const [k, col, minzoom] of [[0, '#4db6ac', 9], [1, '#00695c', 6]]) {
        map.addImage('dia' + k, dia(col, 24), { pixelRatio: 2 });
        map.addLayer({ id: 'bus' + k, type: 'symbol', source: 'bus', minzoom, filter: ['==', ['get', 'k'], k],
          layout: { 'icon-image': 'dia' + k, 'icon-allow-overlap': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 6, .6, 12, .95, 16, 1.2] } });
      }
      busData.then(d => {
        const rows = d ? d.b : [];
        if (!rows.length) return;
        map.getSource('bus').setData({ type: 'FeatureCollection', features: rows.map(r => ({ type: 'Feature', properties: { k: r[2], n: r[3] },
          geometry: { type: 'Point', coordinates: [r[1], r[0]] } })) });
        $('n-bus').textContent = fmt(rows.length) + '곳';
        if (meta.bus) $('bus-note').textContent += ` 공식 집계(한국교통안전공단, ${meta.bus.table.slice(-8, -4)}년 말)로는 버스터미널이 전국 ${fmt(meta.bus.n)}곳이고, 지도에는 정류장·매표소도 함께 나옵니다.`;
      });
      for (const k of [0, 1]) map.on('click', 'bus' + k, e => { if (radiusOn) return; const p = e.features[0].properties;
        pop(e.lngLat, `<b>${esc(p.n)}</b><br>${k ? '버스터미널' : '버스 정류장·매표소'}<br><small>출처: OpenStreetMap</small>`); });
      map.on('click', 'pts', e => { if (radiusOn) return;
        const p = e.features[0].properties;
        new maplibregl.Popup({ maxWidth: '280px' }).setLngLat(e.lngLat).setHTML(
          `<b>${esc(p.name)}</b><br>${esc(T[p.t].name)} · ${ST[p.s]}<br>${esc(p.addr)}<br><small>인허가 ${esc(p.date)}${p.age >= 0 ? ` (${p.age}년)` : ''}${p.closed ? ' · 폐업 ' + esc(p.closed) : ''}${p.ap ? ' · 위치는 동 단위 근사' : ''}</small>`).addTo(map);
      });
      map.on('click', 'tour', e => { if (radiusOn) return;
        const p = e.features[0].properties;
        new maplibregl.Popup({ maxWidth: '260px' }).setLngLat(e.lngLat).setHTML(
          `${p.img ? `<img src="${esc(p.img)}" alt="" style="width:100%;border-radius:4px;margin-bottom:6px">` : ''}<b>${esc(p.name)}</b><br>${esc(TOUR.types[p.t])}<br>${esc(p.addr)}<br>${p.n3 != null ? `영업 숙소 반경 1km ${fmt(p.n1)}곳 · 3km ${fmt(p.n3)}곳<br>` : ''}<small>출처: 한국관광공사 TourAPI</small>`).addTo(map);
      });
      // 전국 보기의 시군구 원: 그 지역으로 가거나 비교 목록에 담기
      map.on('click', 'areas', e => { if (radiusOn) return;
        const { si, gi, n } = e.features[0].properties, r = { si, gi };
        const pp = new maplibregl.Popup({ maxWidth: '240px', className: 'areapop' }).setLngLat(e.lngLat).setHTML(
          `<b>${esc(regLabel(r))}</b><br>시설 ${fmt(n)}곳<br><button class="btn" data-a="go">이 지역 보기</button><button class="btn" data-a="cmp">＋ 비교에 담기</button>`).addTo(map);
        pp.getElement().addEventListener('click', async ev => {
          const b = ev.target.closest('button[data-a]'); if (!b) return;
          if (b.dataset.a === 'go') { pp.remove(); await setSido(si); setSgg(gi); }
          else b.textContent = addCmp(r) ? '담았습니다 ✓' : state.cmp.length >= 7 ? '비교는 7곳까지' : '이미 담겨 있음';
        });
      });
      const pop = (ll, html) => new maplibregl.Popup({ maxWidth: '260px' }).setLngLat(ll).setHTML(html).addTo(map);
      map.on('click', 'airports', e => { if (radiusOn) return;
        const p = e.features[0].properties, nm = p['name:ko'] || p.name, k = kacOf(nm), n = k ? kac.years.length - 1 : 0;
        pop(e.lngLat, `<b>${esc(nm)}</b>${p.iata ? ` (${esc(p.iata)})` : ''}<br>${k ? (k.dom[n] == null || k.intl[n] == null ? `${kac.years[n]}년 여객: 원자료에 ${k.dom[n] == null ? '국내선' : '국제선'} 값이 빠져 있음<br>`
          : `${kac.years[n]}년 여객 ${fmt(k.dom[n] + k.intl[n])}명 (국내선 ${fmt(k.dom[n])} · 국제선 ${fmt(k.intl[n])})<br>`) : ''}<small>출처: OpenStreetMap${k ? ', 한국공항공사' : ''}</small>`);
      });
      for (const l of ['subway', 'ktx']) map.on('click', l, e => { if (radiusOn) return; const p = e.features[0].properties; pop(e.lngLat, `<b>${esc(p.n)}</b><br><small>출처: OpenStreetMap</small>`); });
      map.on('click', 'park-fill', e => { if (radiusOn) return;
        if (map.queryRenderedFeatures(e.point, { layers: ['pts', 'tour', 'fest', 'food0', 'food1', 'bus0', 'bus1', 'areas', 'airports', 'rail-st', 'subway', 'ktx'].filter(l => map.getLayer(l)) }).length) return;
        const p = e.features[0].properties;
        pop(e.lngLat, `<b>${esc(p.park)}</b><br>지도상 면적 약 ${fmt(p.km2)}㎢<br><small>${p.src === 'traced' ? '지정 도면을 따라 그린 근사 경계 (지정 면적 66.859㎢) · 2026.3.3 지정' : '출처: OpenStreetMap 경계 (공식 지정 면적과 다를 수 있음)'}</small>`);
      });
      map.on('click', 'rail-st', e => { if (radiusOn) return; const p = e.features[0].properties; pop(e.lngLat, `<b>${esc(p['name:ko'] || p.name || '역')}</b><br><small>출처: OpenStreetMap</small>`); });
      for (const [ck, ls] of [['ck-park', ['park-fill', 'park-line', 'park-label']], ['ck-air', ['airports']], ['ck-rail', ['rail-line', 'rail-st', 'subway']], ['ck-ktx', ['ktx']], ['ck-food0', ['food0']], ['ck-food1', ['food1']], ['ck-bus', ['bus0', 'bus1']]]) {
        const sync = () => ls.forEach(l => map.getLayer(l) && map.setLayoutProperty(l, 'visibility', $(ck).checked ? 'visible' : 'none'));
        $(ck).onchange = sync; sync();
      }
      for (const l of ['pts', 'areas', 'tour', 'fest', 'food0', 'food1', 'bus0', 'bus1', 'airports', 'rail-st', 'subway', 'ktx', 'park-fill']) {
        map.on('mouseenter', l, () => { map.getCanvas().style.cursor = 'pointer'; });
        map.on('mouseleave', l, () => { map.getCanvas().style.cursor = ''; });
      }
      // 반경 분석: 버튼을 켜고 지도를 누르면 그 지점 반경 0.5·1·3km 안 영업 숙소를 업종별로 셈(근처 광역의 시설 목록 사용)
      map.addSource('pick-ring', { type: 'geojson', data: empty });
      map.addLayer({ id: 'pick-ring', type: 'line', source: 'pick-ring', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#c0392b', 'line-width': 1.8, 'line-dasharray': [3, 2] } });
      map.addLayer({ id: 'pick-ring-label', type: 'symbol', source: 'pick-ring', filter: ['==', ['geometry-type'], 'Point'],
        layout: { 'text-field': ['get', 'l'], 'text-font': font, 'text-size': 11, 'text-anchor': 'bottom' }, paint: { 'text-color': '#922b21', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });
      const radBtn = document.createElement('button');
      radBtn.className = 'radbtn'; radBtn.type = 'button'; radBtn.textContent = '📍 반경 분석'; radBtn.setAttribute('aria-pressed', 'false');
      radBtn.title = '켜고 지도를 누르면 그 지점 반경 0.5·1·3km 안 영업 숙소를 셉니다';
      map.addControl({ onAdd: () => { const d = document.createElement('div'); d.className = 'maplibregl-ctrl'; d.appendChild(radBtn); return d; }, onRemove: () => {} }, 'top-left');
      let radPop = null;
      radBtn.onclick = () => { radiusOn = !radiusOn; radBtn.setAttribute('aria-pressed', String(radiusOn)); map.getCanvas().style.cursor = radiusOn ? 'crosshair' : '';
        if (!radiusOn && radPop) radPop.remove(); };
      map.on('mousemove', () => { if (radiusOn) map.getCanvas().style.cursor = 'crosshair'; });
      map.on('click', e => {  // 행사 수용력: 지도에서 기준 지점 고르기
        if (!evPicking) return;
        evPicking = false; $('ev-pick').setAttribute('aria-pressed', 'false'); map.getCanvas().style.cursor = '';
        evPoint = [e.lngLat.lat, e.lngLat.lng, `지도에서 고른 지점 (${e.lngLat.lat.toFixed(4)}, ${e.lngLat.lng.toFixed(4)})`, true]; evKey = '';
        renderEvent(); $('ev-sec').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      map.on('click', async e => {
        if (!radiusOn) return;
        const { lat, lng: lon } = e.lngLat, kx = 111.32 * Math.cos(lat * Math.PI / 180), RR = [0.5, 1, 3];
        const near = S.map((sd, si) => si).filter(si => S[si].sggc.some(c => c && Math.hypot((c[0] - lat) * 110.95, (c[1] - lon) * kx) < 45));
        const det = await Promise.all(near.map(loadDetail)), cnt = new Map();
        for (const d of det) for (const r of d.rows) {
          if (r[0] == null || r[13] || r[6] !== 0 || !state.types.has(r[2])) continue;
          const d2 = ((r[0] - lat) * 110.95) ** 2 + ((r[1] - lon) * kx) ** 2;
          if (d2 > 9) continue;
          const c = cnt.get(r[2]) || cnt.set(r[2], [0, 0, 0]).get(r[2]);
          RR.forEach((km, k) => { if (d2 <= km * km) c[k]++; });
        }
        const rows = [...cnt].sort((a, b) => b[1][1] - a[1][1] || b[1][2] - a[1][2]), tot = RR.map((_, k) => rows.reduce((a, [, c]) => a + c[k], 0));
        const feats = RR.flatMap(km => { const g = []; for (let k = 0; k <= 72; k++) { const a = k / 72 * 2 * Math.PI; g.push([lon + km / kx * Math.sin(a), lat + km / 110.95 * Math.cos(a)]); }
          return [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: g } }, { type: 'Feature', properties: { l: km < 1 ? km * 1000 + 'm' : km + 'km' }, geometry: { type: 'Point', coordinates: [lon, lat + km / 110.95] } }]; });
        map.getSource('pick-ring').setData({ type: 'FeatureCollection', features: feats });
        if (radPop) radPop.remove();
        const top = rows.slice(0, 8), rest = rows.slice(8);
        radPop = new maplibregl.Popup({ maxWidth: '320px', className: 'radpop' }).setLngLat(e.lngLat).setHTML(
          `<b>이 지점 주변 영업 숙소</b><table><thead><tr><th>업종</th><th>500m</th><th>1km</th><th>3km</th></tr></thead><tbody>`
          + top.map(([t, c]) => `<tr><td><span class="sw" style="background:var(--c${catOf[t]})"></span>${esc(T[t].name)}</td>${c.map(v => `<td>${fmt(v)}</td>`).join('')}</tr>`).join('')
          + (rest.length ? `<tr><td>그 밖의 ${rest.length}개 업종</td>${RR.map((_, k) => `<td>${fmt(rest.reduce((a, [, c]) => a + c[k], 0))}</td>`).join('')}</tr>` : '')
          + `<tr><td><b>합계</b></td>${tot.map(v => `<td><b>${fmt(v)}</b></td>`).join('')}</tr></tbody></table>`
          + `<small>선택 업종 · 좌표가 정확한 시설만(동 단위 근사 위치 제외) · 직선거리. 반경 분석을 끄려면 지도 왼쪽 위 버튼.</small>`).addTo(map);
        radPop.on('close', () => map.getSource('pick-ring').setData(empty));
      });
      update(!!D);  // 공유 링크로 지역이 이미 골라져 있으면 그 지역으로
      if (state.cmp.length && !unionOn()) fitRegs(state.cmp);
    });
  }
  // 행정구역 경계: 고른 광역·기초(묶음·합쳐 보기는 그 기초들). OpenStreetMap 경계, build.py → admin/<si>.json
  const adminCache = {};
  let adminTok = 0;
  async function drawAdmin() {
    if (!mapReady) return;
    const tok = ++adminTok, regs = U ? U.regs : state.sido >= 0 ? [curReg()] : [], feats = [];
    for (const r of regs) {
      const a = await (adminCache[r.si] ||= getJSON(`data/admin/${r.si}.json`, null));
      if (!a) continue;
      for (const rs of gisOf(r) ? gisOf(r).map(gi => a.sgg[gi]) : [a.sido]) if (rs) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: rs } });
    }
    if (tok === adminTok) map.getSource('admin').setData({ type: 'FeatureCollection', features: feats });
  }
  /* ---------- timeline ---------- */
  function tlRowOK(r) {
    const { mode, year: Y } = state.tl;
    if (mode === 'new') return r[7] === Y;
    if (mode === 'open') return r[7] > 0 && r[7] <= Y && !(r[6] === 2 && (!r[8] || r[8] <= Y));
    return state.status < 0 || r[6] === state.status;
  }
  function tlSeries() {
    // newY[y]: 인허가 수, openY[y]: 그 해 말 운영 중(인허가 ≤ y, 폐업 안 했거나 폐업연도 > y). 폐업일 없는 폐업은 제외.
    const n = yNow - TL0 + 1, newY = new Array(n).fill(0), diff = new Array(n + 1).fill(0);
    const ix = y => Math.max(0, Math.min(n, y - TL0));
    const span = (y, cy, w) => { if (!y || y > yNow) return; diff[ix(y)] += w; if (cy) diff[ix(cy)] -= w; };
    if (!D) {
      for (const r of cube) if (state.types.has(r[2]) && r[4] > 0) { if (r[4] >= TL0 && r[4] <= yNow) newY[r[4] - TL0] += r[5]; if (r[3] < 2) span(r[4], 0, r[5]); }
      for (const r of close) if (state.types.has(r[2]) && r[4] > 0) span(r[4], r[3], r[5]);
    } else {
      for (const r of D.rows) {
        if (!inDetail(r) || !state.types.has(r[2]) || !r[7]) continue;
        if (r[7] >= TL0 && r[7] <= yNow) newY[r[7] - TL0]++;
        if (r[6] === 2) { if (r[8]) span(r[7], r[8], 1); } else span(r[7], 0, 1);
      }
    }
    const openY = []; let acc = 0;
    for (let i = 0; i < n; i++) { acc += diff[i]; openY.push(acc); }
    return { newY, openY };
  }
  // 업종 옆 숫자: 타임라인을 켜면 지도와 같은 기준(그 해 신규 인허가 또는 그 해 말 운영 중)으로 셈
  function drawTypeCounts(a) {
    const { mode, year: Y } = state.tl;
    let c = a && a.allType;
    if (mode !== 'off') {
      c = T.map(() => 0);
      if (!D) {
        for (const r of cube) if (mode === 'new' ? r[4] === Y : r[3] < 2 && r[4] > 0 && r[4] <= Y) c[r[2]] += r[5];
        if (mode === 'open') for (const r of close) if (r[4] > 0 && r[4] <= Y && r[3] > Y) c[r[2]] += r[5];
      } else for (const r of D.rows) if (inDetail(r) && tlRowOK(r)) c[r[2]]++;
    }
    T.forEach((_, i) => { $('tn' + i).textContent = fmt(c[i]); });
    catTypes.forEach((items, ci) => { if ($('cn' + ci)) $('cn' + ci).textContent = fmt(items.reduce((p, i) => p + c[i], 0)); });
    $('type-basis').textContent = mode === 'off' ? '' : ` · 숫자는 ${Y}년 ${mode === 'new' ? '신규 인허가' : '말 운영 중'}`;
  }
  let tlCache = null;
  function drawTimeline() {
    const { newY, openY } = tlCache = tlSeries(), { mode, year } = state.tl, i0 = year - TL0;
    const vals = mode === 'new' ? newY : openY, n = vals.length;
    const W = 900, H = 120, L = 52, R = 8, Tp = 10, B = 20, iw = W - L - R, ih = H - Tp - B, bw = iw / n;
    const mx = Math.max(1, ...vals), step = niceStep(mx), top = Math.ceil(mx / step) * step;
    let s = '';
    for (let v = 0; v <= top; v += top) { const y = Tp + ih - v / top * ih; s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/><text x="${L - 8}" y="${y + 4}" text-anchor="end">${fmt(v)}</text>`; }
    if (mode === 'new') vals.forEach((v, i) => { if (v) s += `<rect x="${L + i * bw + bw * .15}" y="${Tp + ih - v / top * ih}" width="${bw * .7}" height="${v / top * ih}" fill="var(--c0)" opacity="${i === i0 ? 1 : .55}"/>`; });
    else {
      const pts = vals.map((v, i) => `${L + i * bw + bw / 2},${Tp + ih - v / top * ih}`).join(' ');
      s += `<polygon points="${L + bw / 2},${Tp + ih} ${pts} ${L + (n - .5) * bw},${Tp + ih}" fill="var(--c0)" opacity=".15"/><polyline points="${pts}" fill="none" stroke="var(--c0)" stroke-width="2"/>`;
    }
    for (let y = TL0; y <= yNow; y += 5) s += `<text x="${L + (y - TL0) * bw + bw / 2}" y="${H - 4}" text-anchor="middle">${y}</text>`;
    if (mode !== 'off') { const x = L + i0 * bw + bw / 2; s += `<line x1="${x}" x2="${x}" y1="${Tp}" y2="${Tp + ih}" stroke="var(--fg)" stroke-width="1.5"/><circle cx="${x}" cy="${Tp + ih - vals[i0] / top * ih}" r="4" fill="var(--fg)"/>`; }
    s += `<rect id="tl-hit" x="${L}" y="${Tp}" width="${iw}" height="${ih}" fill="transparent" style="cursor:pointer"/>`;
    $('tl-chart').innerHTML = s;
    $('tl-chart-title').textContent = mode === 'new' ? `${regionName()} 연도별 신규 인허가` : `${regionName()} 연도별 운영 중 시설 수 (그 해 말 기준)`;
    $('tl-label').textContent = mode === 'off' ? '타임라인 꺼짐' : `${year}년 ${mode === 'new' ? '신규 인허가' : '운영 중'} ${fmt(vals[i0] || 0)}곳`;
  }
  function setTL(patch) {
    Object.assign(state.tl, patch);
    const on = state.tl.mode !== 'off';
    document.querySelectorAll('#tl-seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.m === state.tl.mode)));
    $('tl-year').disabled = $('tl-play').disabled = !on; $('tl-year').value = state.tl.year;
    $('f-status').disabled = on;
    $('map-sub').textContent = on ? '타임라인을 쓰는 동안 지도는 영업 상태 필터 대신 고른 연도 기준으로 보여줍니다.' : '전국 보기에서는 시군구별 원 크기가 시설 수입니다. 광역을 고르면 시설 하나하나가 점으로 나옵니다.';
    if (!on) stopPlay();
    drawTimeline(); drawMap(false); drawTypeCounts(on ? null : agg());
  }
  let timer = null;
  const stopPlay = () => { clearInterval(timer); timer = null; $('tl-play').textContent = '▶ 재생'; };
  $('tl-seg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setTL({ mode: b.dataset.m }); });
  $('tl-year').min = TL0; $('tl-year').max = yNow; $('tl-year').value = yNow;
  $('tl-year').oninput = e => setTL({ year: +e.target.value });
  $('tl-play').onclick = () => {
    if (timer) { stopPlay(); return; }
    if (state.tl.year >= yNow) setTL({ year: 2000 });
    $('tl-play').textContent = '❚❚ 정지';
    timer = setInterval(() => { if (state.tl.year >= yNow) { stopPlay(); return; } setTL({ year: state.tl.year + 1 }); }, 800);
  };
  $('tl-chart').addEventListener('click', e => {
    if (state.tl.mode === 'off' || e.target.id !== 'tl-hit') return;
    const r = e.target.getBoundingClientRect(), f = (e.clientX - r.left) / r.width;
    setTL({ year: Math.max(TL0, Math.min(yNow, TL0 + Math.floor(f * (yNow - TL0 + 1)))) });
  });

  async function drawTour() {
    if (!mapReady) return;
    const regs = U ? U.regs : state.sido < 0 ? [] : [{ si: state.sido, gi: state.sgg }];
    if (!regs.length || !state.tour.size) { map.getSource('tour').setData(empty); return; }
    const key = JSON.stringify(regs), all = await Promise.all(regs.map(r => loadTour(r.si)));
    if (key !== JSON.stringify(U ? U.regs : state.sido < 0 ? [] : [{ si: state.sido, gi: state.sgg }])) return;
    const rows = regs.flatMap((g, k) => all[k].filter(r => g.gi < 0 || r[3] === g.gi));
    map.getSource('tour').setData({ type: 'FeatureCollection', features: rows.filter(r => state.tour.has(r[2])).map(r => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [r[1], r[0]] }, properties: { t: r[2], name: r[4], addr: r[5], img: r[6], n1: r[8], n3: r[9] } })) });
  }
  function drawMap(fly) {
    if (!mapReady) return;
    if (!D) {
      const cnt = {};
      const add = (r, n) => { cnt[r[0] + ':' + r[1]] = (cnt[r[0] + ':' + r[1]] || 0) + n; };
      const { mode, year: Y } = state.tl;
      for (const r of cube) {
        if (!state.types.has(r[2])) continue;
        if (mode === 'off' ? (state.status < 0 || r[3] === state.status) : mode === 'new' ? r[4] === Y : (r[3] < 2 && r[4] > 0 && r[4] <= Y)) add(r, r[5]);
      }
      if (mode === 'open') for (const r of close) if (state.types.has(r[2]) && r[4] > 0 && r[4] <= Y && r[3] > Y) add(r, r[5]);
      const feats = [];
      S.forEach((s, si) => s.sgg.forEach((g, gi) => { const c = s.sggc[gi], n = cnt[si + ':' + gi] || 0;
        if (c && n) feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [c[1], c[0]] }, properties: { n, si, gi } }); }));
      map.getSource('areas').setData({ type: 'FeatureCollection', features: feats });
      map.getSource('pts').setData(empty);
      drawTour();
      if (fly) map.flyTo({ center: [127.8, 36.2], zoom: 5.6 });
      return;
    }
    map.getSource('areas').setData(empty);
    const feats = [];
    for (const r of D.rows) {
      if (r[0] == null || !inDetail(r) || !state.types.has(r[2]) || !tlRowOK(r)) continue;
      feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [r[1], r[0]] },
        properties: { t: r[2], c: catOf[r[2]], s: r[6], name: r[9], addr: r[10], date: r[11], closed: r[12], ap: r[13], age: r[7] > 0 ? yNow - r[7] : -1 } });
    }
    map.getSource('pts').setData({ type: 'FeatureCollection', features: feats });
    drawTour();
    if (fly) fitLL(feats.map(f => f.geometry.coordinates), .01);
  }
  // 점들이 보이게 지도를 맞춤. 점이 많으면 양 끝 2%(좌표가 잘못 찍힌 시설, 멀리 떨어진 섬)는 범위에서 뺌
  function fitLL(pts, pad) {
    if (!mapReady || !pts.length) return;
    const q = (xs, f) => { xs.sort((a, b) => a - b); return xs[Math.min(xs.length - 1, Math.max(0, Math.round((xs.length - 1) * f)))]; };
    const cut = pts.length >= 40 ? .02 : 0, xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const b = [[q(xs, cut) - pad, q(ys, cut) - pad], [q(xs, 1 - cut) + pad, q(ys, 1 - cut) + pad]];
    map.fitBounds(b, { padding: 40, maxZoom: 14, duration: 800 });
  }
  // 비교 목록의 지역들이 한 화면에 들어오게 (시군구 중심점 기준, 전국이 끼어 있으면 전국)
  function fitRegs(regs) {
    if (!mapReady) return;
    if (regs.some(r => r.si < 0)) { map.flyTo({ center: [127.8, 36.2], zoom: 5.6 }); return; }
    fitLL(regs.flatMap(r => (gisOf(r) || S[r.si].sgg.map((_, gi) => gi)).map(gi => S[r.si].sggc[gi]).filter(Boolean).map(c => [c[1], c[0]])), .12);
  }

  /* ---------- render ---------- */
  function rowsHTML(entries, opt) {
    // entries: [{name, value, total?, color, mark?, extra}]
    const mx = Math.max(1e-9, ...entries.map(e => e.value), ...entries.map(e => e.mark || 0));
    return entries.map(e => `<${opt.button ? `button class="row" data-k="${e.k}"` : 'div class="row"'}><span class="nm">${e.color ? `<span class="sw" style="background:${e.color}"></span>` : ''}<span>${esc(e.name)}</span></span>
      <span class="track"><i style="width:${e.value / mx * 100}%;background:${e.color || 'var(--c0)'}"></i>${e.mark != null ? `<b style="left:calc(${e.mark / mx * 100}% - 1px)"></b>` : ''}</span>
      <span class="val">${e.label}<em>${e.extra}</em></span></${opt.button ? 'button' : 'div'}>`).join('');
  }
  function update(fly) {
    const a = agg(), [nb, nn] = natType(), names = childNames();
    const stLabel = state.status < 0 ? '전체 상태' : ST[state.status];
    drawTypeCounts(a);

    const topT = a.byType.map((v, i) => [v, i]).sort((x, y) => y[0] - x[0])[0];
    const recent = [yNow - 2, yNow - 1, yNow].reduce((s, y) => s + (a.byYear[y] ? a.byYear[y].reduce((p, q) => p + q, 0) : 0), 0);
    const topA = Object.entries(a.byArea).sort((x, y) => y[1] - x[1])[0];
    $('kpis').innerHTML = [
      [fmt(a.total), `${regionName()} · ${stLabel}`],
      [topT && topT[0] ? esc(T[topT[1]].name) : '-', topT && a.total ? `최다 업종 (${pct(topT[0], a.total)})` : '최다 업종'],
      [fmt(recent), `${yNow - 2}~${yNow}년 인허가`],
      [topA ? esc(names[topA[0]] ?? '-') : '-', topA ? `가장 많은 ${childLabel()} (${fmt(topA[1])})` : '하위 지역 없음'],
      (() => { const dp = !U && state.dong >= 0 && state.ri < 0 && D && D.dpop ? (D.dpop[state.sgg] || [])[state.dong] : null;
        if (dp) return [fmt(dp) + '명', `읍·면·동 주민 (${meta.dpop_year}년 생활계 인구현황) · 주민 1천 명당 숙소 ${(a.total / (dp / 1e3)).toFixed(1)}곳`];
        const pop = curPop();
        return [pop ? fmt(pop) + '명' : '-', pop ? `주민등록 인구 (${popYm()}${!U && state.dong >= 0 ? ', 시군구 전체' : ''})${!U && state.dong >= 0 ? '' : ` · 주민 1천 명당 숙소 ${(a.total / (pop / 1e3)).toFixed(1)}곳`}` : '주민등록 인구 자료 없음']; })(),
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${k[1]}</span></div>`).join('');

    // share by sub-type
    const order = T.map((_, i) => i).filter(i => state.types.has(i)).sort((x, y) => a.byType[y] - a.byType[x]);
    $('share').innerHTML = rowsHTML(order.map(i => ({ name: T[i].name, value: a.byType[i] / (a.total || 1), color: `var(--c${catOf[i]})`,
      mark: D ? nb[i] / (nn || 1) : null, label: pct(a.byType[i], a.total), extra: fmt(a.byType[i]) + '곳' })), {}) || '<p class="note">선택한 업종이 없습니다.</p>';
    csvSet('share', ['업종', '시설 수', '비중(%)'], order.map(i => [T[i].name, a.byType[i], a.total ? (a.byType[i] / a.total * 100).toFixed(2) : '']));
    $('share-sub').textContent = topT && a.total ? `${regionName()}(${stLabel}) ${fmt(a.total)}곳 중 ${T[topT[1]].name} 비중이 ${pct(topT[0], a.total)}로 가장 큽니다.` : '';

    drawYears(a.byP);

    // ranking of child areas: 막대는 업종 구성(상위 8개 업종 + 기타)
    const ranks = Object.entries(a.byArea).sort((x, y) => y[1] - x[1]);
    const G = typeGroups(a, order), nm = k => names[k] ?? '(미상)', gN = (k, g) => g.ts.reduce((p, t) => p + ((a.areaType[k] || [])[t] || 0), 0);
    $('rank-title').textContent = level() >= 4 ? '하위 지역 없음' : `${regionName()} ${childLabel()}별 시설 수`;
    const top3 = ranks.slice(0, 3), top3n = top3.reduce((p, r) => p + r[1], 0);
    $('rank-sub').textContent = ranks.length > 3 ? `상위 3개 ${areaWord()}(${top3.map(r => nm(r[0])).join('·')})에 ${fmt(top3n)}곳, 전체의 ${pct(top3n, a.total)}가 모여 있습니다. 막대는 업종별 구성입니다.` : '';
    $('rank-legend').innerHTML = ranks.length ? G.map(g => `<span><i style="background:${g.col}"></i>${esc(g.name)}</span>`).join('') : '';
    const mxA = ranks.length ? ranks[0][1] : 1;
    $('rank').innerHTML = ranks.map(([k, v]) => {
      let acc = 0, segs = '';
      for (const g of G) { const n = gN(k, g); if (!n) continue;
        segs += `<i style="left:${acc / mxA * 100}%;width:${n / mxA * 100}%;background:${g.col};border-radius:0;box-shadow:inset -1.5px 0 var(--panel)"></i>`; acc += n; }
      return `<button class="row" data-k="${k}"><span class="nm"><span>${esc(nm(k))}</span></span><span class="track">${segs}</span><span class="val">${fmt(v)}<em>${pct(v, a.total)}</em></span></button>`;
    }).join('') || '<p class="note">더 작은 지역 단위가 없습니다.</p>';
    csvSet('rank', [childLabel() || '지역', '시설 수', '비중(%)', ...G.map(g => g.name)],
      ranks.map(([k, v]) => [nm(k), v, a.total ? (v / a.total * 100).toFixed(2) : '', ...G.map(g => gN(k, g))]));
    renderAreaTables(a, ranks, G, nm, gN);

    renderStatus(a, names);
    renderCompare();
    renderDemandVis();
    renderKix(); renderLodem(); renderFoodDem(); renderFood();
    renderOverview(); renderPolicy(); renderEvent(); renderFav(); renderEffect();
    renderSupply();
    renderSummary(a, renderTrend(names));
    renderRegAge();
    renderMinbak(names);
    renderStations(); renderTerminals(); renderTrr();
    renderRecent(); renderYTD(); renderChange(); renderSD(); renderHotel(); renderType(); renderScen(); render3T(); renderMatrix(); if ($('choro-mode').value === 'net') renderChoro();
    renderSurv();
    syncMore();
    renderFest();
    renderPark();
    writeHash();
    drawTimeline();
    drawMap(fly);
    drawAdmin();
  }
  // 상위 8개 업종은 각자 색, 나머지는 '기타'로 묶음 (지역별 막대·교차표 공용)
  const TYPE_PAL = ['var(--c0)', 'var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)', '#e04f5f'];
  function typeGroups(a, order) {
    const used = order.filter(t => a.byType[t] > 0), top = used.slice(0, 8), rest = used.slice(8);
    const G = top.map((t, i) => ({ name: T[t].name, ts: [t], col: TYPE_PAL[i] }));
    if (rest.length) G.push({ name: `기타 (${rest.slice(0, 4).map(t => T[t].name).join('·')}${rest.length > 4 ? ' 등' : ''})`, short: '기타', ts: rest, col: '#959ca6' });
    return G;
  }
  // 지역 × 연도 신규 인허가, 지역 × 업종 교차표 (상위 20개 지역)
  const areaWord = () => ({ 기초: '시군구', '': '지역' })[childLabel()] ?? childLabel();
  let ayMode = 'n';
  function renderAreaTables(a, ranks, G, nm, gN) {
    const rows = ranks.slice(0, 20), lbl = areaWord(), more = ranks.length > rows.length ? ` · 시설 수 상위 ${rows.length}개 ${lbl}` : '';
    const heat = (v, mx, rgb) => v ? `style="background:color-mix(in srgb,${rgb} ${Math.round(8 + v / mx * 62)}%,transparent)"` : '';
    $('ay-sec').hidden = $('at-sec').hidden = !rows.length;
    if (!rows.length) return;
    const years = []; for (let y = yNow - 14; y <= yNow; y++) years.push(y);
    const colT = years.map(y => rows.reduce((p, [k]) => p + ((a.areaYear[k] || {})[y] || 0), 0));
    const val = (k, j) => { const n = (a.areaYear[k] || {})[years[j]] || 0; return ayMode === 'n' ? n : colT[j] ? n / colT[j] : 0; };
    const mxY = Math.max(1e-9, ...rows.flatMap(([k]) => years.map((_, j) => val(k, j))));
    const cell = v => !v ? '·' : ayMode === 'n' ? fmt(v) : Math.round(v * 100) + '%';
    document.querySelectorAll('#ay-mode button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === ayMode)));
    $('ay-title').textContent = `${lbl}별 연도별 신규 인허가, 최근 15년`;
    $('ay-table').innerHTML = `<thead><tr><th>${esc(lbl)}</th>${years.map(y => `<th>${y}${y === yNow ? '*' : ''}</th>`).join('')}</tr></thead><tbody>`
      + rows.map(([k]) => `<tr><td>${esc(nm(k))}</td>${years.map((_, j) => { const v = val(k, j); return `<td ${heat(v, mxY, 'var(--c1)')}>${cell(v)}</td>`; }).join('')}</tr>`).join('')
      + `<tr class="sum"><td>합계</td>${colT.map(v => `<td>${ayMode === 'n' ? fmt(v) : v ? '100%' : '·'}</td>`).join('')}</tr></tbody>`;
    $('ay-sub').textContent = `${regionName()} · ${state.status < 0 ? '전체 상태' : ST[state.status]} 시설의 인허가 연도${more}. ${yNow}년은 진행 중입니다.`;
    csvSet('ay-table', [lbl, ...years], rows.map(([k]) => [nm(k), ...years.map(y => (a.areaYear[k] || {})[y] || 0)]));
    const mxT = Math.max(1, ...rows.flatMap(([k]) => G.map(g => gN(k, g))));
    $('at-title').textContent = `${lbl}와 업종 교차표`;
    $('at-sub').textContent = `칸이 진할수록 그 ${lbl}에 그 업종이 많습니다${more}.`;
    $('at-table').innerHTML = `<thead><tr><th>${esc(lbl)}</th>${G.map(g => `<th><span class="sw" style="background:${g.col}"></span>${esc(g.short || g.name)}</th>`).join('')}<th>합계</th></tr></thead><tbody>`
      + rows.map(([k, v]) => `<tr><td>${esc(nm(k))}</td>${G.map(g => { const n = gN(k, g); return `<td ${heat(n, mxT, 'var(--c0)')}>${n ? fmt(n) : '·'}</td>`; }).join('')}<td><b>${fmt(v)}</b></td></tr>`).join('')
      + `<tr class="sum"><td>합계</td>${G.map(g => `<td>${fmt(rows.reduce((p, [k]) => p + gN(k, g), 0))}</td>`).join('')}<td>${fmt(rows.reduce((p, r) => p + r[1], 0))}</td></tr></tbody>`;
    csvSet('at-table', [lbl, ...G.map(g => g.name), '합계'], rows.map(([k, v]) => [nm(k), ...G.map(g => gN(k, g)), v]));
  }
  $('ay-mode').addEventListener('click', e => { const x = e.target.closest('button'); if (x) { ayMode = x.dataset.v; update(false); } });
  const drill = e => {
    const b = e.target.closest('button.row'); if (U || !b || b.dataset.k == null) return;
    const k = +b.dataset.k;
    [setSido, setSgg, setDong, setRi][level()]?.(k);
  };
  for (const id of ['rank', 'tr-up', 'tr-down', 'mb-area', 'sup-ratio']) $(id).addEventListener('click', drill);

  /* ---------- 휴업·폐업 ---------- */
  function renderStatus(a, names) {
    const tot = a.st[0] + a.st[1] + a.st[2];
    $('st-kpis').innerHTML = ST.map((s, i) => `<div class="kpi"><b style="color:${STC[i]}">${fmt(a.st[i])}</b><span>${s} (${pct(a.st[i], tot)})</span></div>`).join('')
      + `<div class="kpi"><b>${pct(a.st[2], a.st[0] + a.st[2])}</b><span>누적 폐업률 (폐업 ÷ 영업+폐업)</span></div>`;
    $('st-sub').textContent = `${regionName()} · 선택한 업종 기준. 이 칸은 상단의 영업 상태 필터와 관계없이 세 상태를 모두 보여줍니다.`;
    drawOpenClose(a.openP, a.closeP);
    const order = T.map((_, i) => i).filter(i => state.types.has(i) && a.stType[i].some(Boolean))
      .sort((x, y) => (a.stType[y][2] + a.stType[y][1]) - (a.stType[x][2] + a.stType[x][1]));
    $('st-type').innerHTML = order.map(i => stackRow(T[i].name, a.stType[i], `var(--c${catOf[i]})`)).join('') || '<p class="note">자료가 없습니다.</p>';
    const areas = Object.entries(a.stArea).sort((x, y) => (y[1][1] + y[1][2]) - (x[1][1] + x[1][2]));
    $('st-area-title').textContent = level() >= 4 ? '' : `${childLabel()}별 휴업·폐업 (많은 순)`;
    $('st-area').innerHTML = areas.map(([k, v]) => stackRow(names[k] ?? '(미상)', v)).join('');
    csvSet('st-area', [childLabel() || '지역', '영업', '휴업', '폐업', '누적 폐업률(%)'], areas.map(([k, v]) => [names[k] ?? '(미상)', ...v, v[0] + v[2] ? (v[2] / (v[0] + v[2]) * 100).toFixed(2) : '']));
  }
  function stackRow(name, v, dot) {
    const n = v[0] + v[1] + v[2];
    return `<div class="row stack"><span class="nm">${dot ? `<span class="sw" style="background:${dot}"></span>` : ''}<span>${esc(name)}</span></span>
      <span class="stackbar">${v.map((x, i) => x ? `<span style="flex:${x};background:${STC[i]}" title="${ST[i]} ${fmt(x)}"></span>` : '').join('')}</span>
      <span class="val">폐업 ${pct(v[2], v[0] + v[2])}<em>휴업 ${fmt(v[1])}</em></span></div>`;
  }

  /* ---------- 관광객 추이 · 지역 비교 ----------
     비교 목록(state.cmp)이 비어 있으면 상단 필터의 지역 하나를 보여줍니다. 지역 = {si, gi} (si −1 전국, gi −1 광역 전체). */
  const short = n => n.replace(/(통합특별시|특별자치시|특별자치도|특별시|광역시)$/, '').replace(/^(.).(.)도$/, '$1$2');
  // 지역 = {si, gi} 또는 묶음 {si, gi: -1, grp}. gisOf: 해당 기초 목록 (null = 광역 전체)
  const gisOf = r => r.grp != null ? S[r.si].groups[r.grp].gis : r.gi >= 0 ? [r.gi] : null;
  // 주민등록 인구(월말): 광역은 광역 값, 기초·묶음은 시군구 값의 합, 합쳐 보기는 담은 지역의 합. 읍·면·동은 시군구 값
  const popOfReg = r => { const sum = xs => xs.every(x => x) ? xs.reduce((a, b) => a + b, 0) : null;
    return r.si < 0 ? sum(S.map(sd => sd.pop)) : r.gi < 0 && r.grp == null ? S[r.si].pop || null : sum(gisOf(r).map(gi => (S[r.si].popg || [])[gi])); };
  const curPop = () => U ? (s => s.every(x => x) ? s.reduce((a, b) => a + b, 0) : null)(U.regs.map(popOfReg)) : popOfReg(curReg());
  // 인구감소지역(1)·관심지역(2), 행정안전부 2026.10.7 지정 (build.py → meta.sido[].decl)
  // 법정 도시지역 [용도지역 합계 ㎡, 도시지역 ㎡, 인구, 도시지역 인구] (국토교통부 도시계획현황)
  const urbanOf = r => {
    if (r.si < 0) { const xs = S.map(s => s.urban_sido).filter(Boolean); return xs.length ? [0, 1, 2, 3].map(k => xs.reduce((p, x) => p + x[k], 0)) : null; }
    if (r.grp != null) return S[r.si].groups[r.grp].urban || null;
    return r.gi < 0 ? S[r.si].urban_sido || null : (S[r.si].urban || [])[r.gi] || null;
  };
  const declOf = r => r && r.si >= 0 && r.gi >= 0 ? (S[r.si].decl || [])[r.gi] || 0 : 0;
  const declBadge = r => { const d = declOf(r), plus = d && (S[r.si].declp || []).includes(r.gi);
    if (d) return `<span class="decl${d === 2 ? ' w' : ''}" title="행정안전부 2026.10.7 지정">${d === 1 ? '인구감소지역' : '인구감소관심지역'}${plus ? ' · 활력 플러스' : ''}</span>`;
    const n = r && r.si >= 0 && r.gi < 0 && r.grp == null ? (S[r.si].decl || []).filter(x => x === 1).length : 0;
    return n ? `<span class="decl w">인구감소지역 ${n}곳 포함</span>` : ''; };
  const popYm = () => meta.pop_ym ? `${meta.pop_ym.slice(0, 4)}.${meta.pop_ym.slice(4)} 말` : '';
  const regLabel = r => r.si < 0 ? '전국' : r.grp != null ? `${short(S[r.si].name)} ${S[r.si].groups[r.grp].name}` : r.gi < 0 || S[r.si].sgg[r.gi] === S[r.si].name ? S[r.si].name : `${short(S[r.si].name)} ${S[r.si].sgg[r.gi]}`;
  const inReg = (r, si, gi) => r.si < 0 || (si === r.si && (!gisOf(r) || gisOf(r).includes(gi)));
  const curReg = () => state.sido < 0 ? { si: -1, gi: -1 } : state.grp >= 0 ? { si: state.sido, gi: -1, grp: state.grp } : { si: state.sido, gi: state.sgg };
  const regions = () => state.cmp.length ? state.cmp : [curReg()];
  const unionOn = () => $('cmp-union').checked && state.cmp.some(r => r.si >= 0);
  async function applyUnion() {
    // 합쳐 보기(비교 목록)가 켜져 있으면 그것을, 아니면 드롭다운에서 고른 묶음(예: 광주시)을 하나로 묶어 보여줍니다.
    // 묶음은 기초들로 풀고, 광역 전체가 담겨 있으면 그 광역의 기초는 중복이라 뺍니다. 전국 칩은 제외합니다.
    let regs, label = null;
    if (unionOn()) regs = state.cmp.filter(r => r.si >= 0).flatMap(r => r.grp != null ? gisOf(r).map(gi => ({ si: r.si, gi })) : [r]);
    else if (state.grp >= 0) { regs = gisOf(curReg()).map(gi => ({ si: state.sido, gi })); label = `${S[state.sido].name} ${S[state.sido].groups[state.grp].name}`; }
    else { if (U) { U = null; D = state.sido < 0 ? null : await loadDetail(state.sido); update(true); } return; }
    regs = regs.filter((r, i) => (r.gi < 0 || !regs.some(x => x.si === r.si && x.gi < 0)) && regs.findIndex(x => x.si === r.si && x.gi === r.gi) === i);
    const sis = [...new Set(regs.map(r => r.si))], det = await Promise.all(sis.map(loadDetail)), rows = [];
    regs.forEach((g, k) => { for (const x of det[sis.indexOf(g.si)].rows) if (g.gi < 0 || x[3] === g.gi) { const y = x.slice(); y[3] = k; y[4] = y[5] = -1; rows.push(y); } });
    U = { regs, names: regs.map(r => label ? S[r.si].sgg[r.gi] : regLabel(r)), label };
    D = { dongs: [], ris: {}, rows };
    update(true);
  }
  $('cmp-union').onchange = applyUnion;
  function renderChips() {
    $('union-wrap').hidden = !state.cmp.length;
    $('cmp-chips').innerHTML = state.cmp.map((r, i) => `<span class="chip"><span class="sw" style="background:var(--c${i})"></span>${esc(regLabel(r))}<button data-i="${i}" aria-label="${esc(regLabel(r))} 빼기">×</button></span>`).join('')
      + (state.cmp.length ? '<button class="btn" id="cmp-clear">비우기</button>' : '');
  }
  function addCmp(r) {  // 비교 목록에 담기(최대 7곳, 중복 제외): 버튼·지역 검색·지도에서 씀
    if (state.cmp.length >= 7 || state.cmp.some(x => regKey(x) === regKey(r))) return false;
    state.cmp.push(r); renderChips(); renderCompare(); applyUnion(); writeHash();
    if (!unionOn()) fitRegs(state.cmp);
    return true;
  }
  $('cmp-add').onclick = () => addCmp(curReg());
  // 지금 고른 광역·기초와 맞닿은 지역(build.py add_neighbours, 경계가 많이 맞닿은 순)을 함께 담기: 인접 비교만 10곳까지
  $('cmp-adj').onclick = () => {
    const r = curReg(), b = $('cmp-adj'), label = b.textContent;
    const nb = r.si < 0 || r.grp != null ? null : r.gi < 0 ? (S[r.si].adj_sido || []).map(si => ({ si, gi: -1 })) : ((S[r.si].adj || [])[r.gi] || []).map(([si, gi]) => ({ si, gi }));
    let msg;
    if (!nb) msg = '광역·기초 하나를 고르세요';
    else if (!nb.length) msg = '맞닿은 지역 없음';
    else {
      let n = 0;
      for (const x of [r, ...nb]) if (state.cmp.length < 10 && !state.cmp.some(y => regKey(y) === regKey(x))) { state.cmp.push(x); n++; }
      renderChips(); renderCompare(); applyUnion(); writeHash();
      if (!unionOn()) fitRegs(state.cmp);
      msg = n ? `${n}곳 담음${state.cmp.length >= 10 && n < nb.length + 1 ? ' (10곳까지)' : ''}` : '이미 담겨 있음';
    }
    b.textContent = msg; setTimeout(() => { b.textContent = label; }, 1800);
  };
  $('cmp-chips').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'cmp-clear') state.cmp = []; else state.cmp.splice(+b.dataset.i, 1);
    renderChips(); renderCompare(); applyUnion(); writeHash();
    if (!unionOn()) fitRegs(state.cmp.length ? state.cmp : [curReg()]);
  });
  const visOf = r => {
    if (!visits) return null;
    if (r.si >= 0 && r.grp == null) return r.gi < 0 ? visits.sido[r.si] : visits.sgg[r.si][r.gi];
    if (r.si >= 0 && S[r.si].groups[r.grp].own) return visits.gsgg ? visits.gsgg[r.si][r.grp] : null;
    if (r.si >= 0) { // 묶음: 기초별 값을 더함 (자료가 없는 분기는 비움)
      const out = [visits.q.map(() => null), visits.q.map(() => null)];
      for (const gi of gisOf(r)) { const v = visits.sgg[r.si][gi]; if (v) for (let j = 0; j < 2; j++) v[j].forEach((x, i) => { if (x != null) out[j][i] = (out[j][i] || 0) + x; }); }
      return out;
    }
    const out = [visits.q.map(() => null), visits.q.map(() => null)];
    for (const v of visits.sido) if (v) for (let j = 0; j < 2; j++) v[j].forEach((x, i) => { if (x != null) out[j][i] = (out[j][i] || 0) + x; });
    return out;
  };
  function visPeriods(per = state.vt.per) {
    // 분기 또는 연도 단위로 묶고, 자료가 95% 미만인 기간(진행 중)을 표시
    const q = visits.q, daysIn = k => { const y = +k.slice(0, 4), leap = (y % 4 === 0) ? 1 : 0;
      return k.length === 4 ? 365 + leap : [90 + leap, 91, 92, 92][+k[5] - 1]; };
    const keys = [], idx = [];
    q.forEach((k, i) => { const key = per === 'y' ? k.slice(0, 4) : k; let j = keys.indexOf(key); if (j < 0) { keys.push(key); idx.push([]); j = keys.length - 1; } idx[j].push(i); });
    const partial = keys.map((k, j) => idx[j].reduce((a, i) => a + visits.qdays[i], 0) < daysIn(k) * .95);
    return { keys, idx, partial };
  }
  function visValues(v, P) {
    const k = state.vt.kind, val = i => k === 't' ? (v[0][i] == null || v[1][i] == null ? null : v[0][i] + v[1][i]) : v[+k][i];
    return P.idx.map(ii => { const xs = ii.map(val); return xs.some(x => x == null) ? null : xs.reduce((a, b) => a + b, 0); });
  }
  function lineChart(svg, tip, labels, series, opt) {
    // series: [{name, color, vals:[number|null]}]; opt.partial: [bool] (점선·빈 점), opt.unit(v) 축 단위
    const W = 900, H = +svg.getAttribute('viewBox').split(' ')[3], L = 64, R = 12, Tp = 14, B = 26, iw = W - L - R, ih = H - Tp - B;
    const all = series.flatMap(s => s.vals).filter(v => v != null), mx = Math.max(1, ...all);
    const step = niceStep(mx / opt.div) * opt.div, top = Math.ceil(mx / step) * step, n = labels.length, bw = iw / n;
    const X = i => L + i * bw + bw / 2, Y = v => Tp + ih - v / top * ih;
    let s = '';
    for (let v = 0; v <= top; v += step) s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${opt.unit(v)}</text>`;
    const every = Math.ceil(n / 12);
    labels.forEach((l, i) => { if ((n - 1 - i) % every === 0) s += `<text x="${X(i)}" y="${H - 8}" text-anchor="middle">${esc(l)}${opt.partial?.[i] ? '*' : ''}</text>`; });
    for (const se of series) {
      let d = '', dash = '';
      se.vals.forEach((v, i) => {
        if (v == null) return;
        const p = `${X(i)},${Y(v)}`, prev = se.vals[i - 1];
        if (opt.partial?.[i] && prev != null) dash += `M${X(i - 1)},${Y(prev)}L${p}`;
        else d += (prev == null ? 'M' : 'L') + p;
      });
      s += `<path d="${d}" fill="none" stroke="${se.color}" stroke-width="2.2"/><path d="${dash}" fill="none" stroke="${se.color}" stroke-width="2" stroke-dasharray="4 4"/>`;
      se.vals.forEach((v, i) => { if (v != null) s += `<circle cx="${X(i)}" cy="${Y(v)}" r="${n > 24 ? 2 : 3}" fill="${opt.partial?.[i] ? 'var(--panel)' : se.color}" stroke="${se.color}" stroke-width="1.5"/>`; });
    }
    labels.forEach((_, i) => { s += `<rect data-i="${i}" x="${L + i * bw}" y="${Tp}" width="${bw}" height="${ih}" fill="transparent"/>`; });
    svg.innerHTML = s;
    attachTip(svg, tip, i => `<b>${esc(labels[i])}${opt.partial?.[i] ? ' (진행 중)' : ''}</b><br>` + series.map(se => `<span class="sw" style="background:${se.color}"></span>${esc(se.name)} ${se.vals[i] == null ? '자료 없음' : opt.tip(se.vals[i])}`).join('<br>'));
  }
  function regStats(r) {
    const Y3 = yNow - 3, inW = y => y > Y3 && y <= yNow, st = [0, 0, 0], tr = { nw: 0, cl: 0, base: 0 }, py = {}, pq = {};
    for (const c of cube) {
      if (!state.types.has(c[2]) || !inReg(r, c[0], c[1])) continue;
      st[c[3]] += c[5];
      if (c[4]) py[c[4]] = (py[c[4]] || 0) + c[5];
      if (inW(c[4])) tr.nw += c[5];
      if (c[3] < 2 && c[4] && c[4] <= Y3) tr.base += c[5];
    }
    if (state.per === 'q') for (const c of cubeq) if (state.types.has(c[2]) && inReg(r, c[0], c[1])) pq[c[4]] = (pq[c[4]] || 0) + c[5];
    for (const c of close) {
      if (!state.types.has(c[2]) || !inReg(r, c[0], c[1])) continue;
      if (inW(c[3])) tr.cl += c[5];
      if (c[4] && c[4] <= Y3 && c[3] > Y3) tr.base += c[5];
    }
    let mb = 0;
    for (const m of minbak) if (m[2] === 0 && inReg(r, m[0], m[1])) mb += m[5];
    const sumV = vs => vs.reduce((a, v) => v ? [a[0] + v[0], a[1] + v[1]] : a, [0, 0]);
    const g = r.grp != null ? S[r.si].groups[r.grp] : null;  // own: 방문객을 묶음 단위로만 가진 묶음(인천 옛 중·동·서구)
    const v = r.si < 0 ? sumV(S.map(s => s.vis)) : g ? (g.own ? g.vis : sumV(gisOf(r).map(gi => (S[r.si].visg || [])[gi]))) : (r.gi < 0 ? S[r.si].vis : (S[r.si].visg || [])[r.gi]);
    return { st, tr, py: state.per === 'q' ? pq : py, mb, v };
  }
  function renderCompare() {
    const R = regions(), cols = R.map((_, i) => state.cmp.length ? `var(--c${i})` : 'var(--c0)');
    $('cmp-sub').textContent = state.cmp.length ? `비교 중: ${R.map(regLabel).join(', ')}` : `${regLabel(R[0])} · 상단 필터에서 지역을 고르고 '＋ 비교에 추가'를 누르면 여러 곳을 나란히 봅니다(광역 무관, 최대 7곳).`;
    document.querySelectorAll('#vt-per button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === state.vt.per)));
    document.querySelectorAll('#vt-kind button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === state.vt.kind)));
    const legend = R.map((r, i) => `<span><i style="background:${cols[i]}"></i>${esc(regLabel(r))}</span>`).join('');
    // 관광객 추이
    if (visits) {
      const P = visPeriods();
      const series = R.map((r, i) => { const v = visOf(r); return { name: regLabel(r), color: cols[i], vals: v ? visValues(v, P) : P.keys.map(() => null) }; });
      $('vt-legend').innerHTML = legend;
      lineChart($('vt'), $('vt-tip'), P.keys.map(k => state.vt.per === 'y' ? k : `${k.slice(2, 4)}.${k.slice(5)}Q`), series,
        { partial: P.partial, div: 1e4, unit: v => !v ? '0' : v >= 1e8 ? (v / 1e8).toFixed(v % 1e8 ? 1 : 0) + '억' : fmt(Math.round(v / 1e4)) + '만', tip: v => fmt(Math.round(v / 1e4)) + '만 명(연인원)' });
      const L = visits.last;
      $('vt-note').textContent = `한국관광공사 데이터랩 휴대폰 기반 방문자 연인원(그 기간 날마다 센 방문자를 더한 값), ${L.slice(0, 4)}.${L.slice(4, 6)}.${L.slice(6)}까지. *·점선은 아직 다 모이지 않은 기간입니다. 외국인은 기초 2019년, 광역 2020년부터 있어 합계는 그 이후만 그립니다.`
        + (R.some(r => r.si === S.findIndex(s => s.name === '인천광역시') && r.gi >= 0) ? ' 인천 신설 구는 2026년부터만 있습니다.' : '');
    } else { $('vt').innerHTML = ''; $('vt-note').textContent = '방문자 자료가 없습니다.'; }
    // 지표 표
    const stats = R.map(regStats), Y3 = yNow - 3;
    const pctS = (a, b) => b ? (a >= 0 ? '+' : '') + (a / b * 100).toFixed(1) + '%' : '-';
    // 체류 지수(한국관광데이터랩): 계절 차이를 줄이려고 최근 12개월 평균. 묶음·전국은 자료 없음
    const KX = [['21', '체류 강도'], ['2102', '숙박 비중']], kv = R.map(r => KX.map(([c]) => kixAvg(r, c)));
    const kf = v => v == null ? '-' : v.toFixed(1);
    $('cmp-table').innerHTML = `<thead><tr><th>지역</th><th>영업 숙소</th><th>연간 외지인</th><th>연간 외국인</th><th>외지인 방문자 연인원 100만 명당 숙소</th><th>외국인 방문자 연인원 100만 명당 숙소</th>${KX.map(k => `<th>${k[1]} 지수</th>`).join('')}<th>${Y3 + 1}~${yNow} 증가율</th><th>누적 폐업률</th><th>영업 도시민박</th><th>법정 도시지역 면적</th><th>도시지역 거주 인구</th></tr></thead><tbody>`
      + R.map((r, i) => { const x = stats[i];
        return `<tr><td><span class="sw" style="background:${cols[i]}"></span>${esc(regLabel(r))}</td><td>${fmt(x.st[0])}</td>${[0, 1].map(j => `<td>${x.v && x.v[j] ? fmt(Math.round(x.v[j] / 1e4)) + '만' : '-'}</td>`).join('')}${[0, 1].map(j => `<td>${x.v && x.v[j] ? (x.st[0] / (x.v[j] / 1e6)).toFixed(1) : '-'}</td>`).join('')}${kv[i].map(v => `<td>${kf(v)}${v != null && kixApprox(r) ? '*' : ''}</td>`).join('')}<td>${pctS(x.tr.nw - x.tr.cl, x.tr.base)}</td><td>${pct(x.st[2], x.st[0] + x.st[2])}</td><td>${fmt(x.mb)}</td>${(u => u ? `<td>${pct(u[1], u[0])}</td><td>${pct(u[3], u[2])}</td>` : '<td>-</td><td>-</td>')(urbanOf(r))}</tr>`; }).join('') + '</tbody>';
    $('cmp-kix-note').hidden = !kix;
    if (kix && !$('cmp-kix-note').dataset.base) $('cmp-kix-note').dataset.base = $('cmp-kix-note').textContent;
    if (kix) $('cmp-kix-note').textContent = $('cmp-kix-note').dataset.base + (R.some(kixApprox) ? ' *는 관광수요지수가 일반구별로만 제공되는 시라서 일반구 값의 단순 평균(근사)입니다.' : '');
    csvSet('cmp-table', ['지역', '영업 숙소', '연간 외지인', '연간 외국인', '외지인 방문자 연인원 100만 명당 숙소', '외국인 방문자 연인원 100만 명당 숙소', ...KX.map(k => `${k[1]} 지수(12개월 평균)`), `${Y3 + 1}~${yNow} 증가율(%)`, '누적 폐업률(%)', '영업 도시민박', '법정 도시지역 면적 비율(%)', '도시지역 거주 인구 비율(%)'],
      R.map((r, i) => { const x = stats[i], u = urbanOf(r);
        return [regLabel(r), x.st[0], x.v ? x.v[0] : '', x.v ? x.v[1] : '', ...[0, 1].map(j => x.v && x.v[j] ? (x.st[0] / (x.v[j] / 1e6)).toFixed(2) : ''),
          ...kv[i].map(v => v == null ? '' : v.toFixed(2)),
          x.tr.base ? ((x.tr.nw - x.tr.cl) / x.tr.base * 100).toFixed(2) : '', x.st[0] + x.st[2] ? (x.st[2] / (x.st[0] + x.st[2]) * 100).toFixed(2) : '', x.mb,
          u && u[0] ? (u[1] / u[0] * 100).toFixed(2) : '', u && u[2] ? (u[3] / u[2] * 100).toFixed(2) : '']; }));
    // 연도별 신규 인허가
    const P = periods(), years = P.keys;
    $('cp-legend').innerHTML = legend;
    lineChart($('cp'), $('cp-tip'), years.map(P.label), R.map((r, i) => ({ name: regLabel(r), color: cols[i], vals: years.map(y => stats[i].py[y] || 0) })),
      { partial: years.map(P.partial), div: 1, unit: fmt, tip: v => fmt(v) + '곳' });
    renderMix();
  }
  // 지역별 숙박업 구성: 지역마다 한 줄, 같은 축의 100% 누적 막대(업종 대분류 또는 영업·휴업·폐업). 비교 목록이 비면 고른 광역의 시군구(전국이면 광역)별
  let mixMode = 'cat';
  function renderMix() {
    const auto = !state.cmp.length;
    const R = !auto ? state.cmp : state.sido < 0 ? S.map((_, si) => ({ si, gi: -1 }))
      : (gisOf(curReg()) || S[state.sido].sgg.map((_, gi) => gi)).map(gi => ({ si: state.sido, gi }));
    const st = mixMode === 'st', parts = st ? ST.map((n, i) => [n, ['var(--ok)', 'var(--pause)', 'var(--closed)'][i]]) : CATS.map((n, i) => [n, `var(--c${i})`]);
    const rows = R.map(r => { const v = parts.map(() => 0);
      for (const c of cube) if (state.types.has(c[2]) && inReg(r, c[0], c[1]) && (st || state.status < 0 || c[3] === state.status)) v[st ? c[3] : catOf[c[2]]] += c[5];
      return { r, v, n: v.reduce((a, b) => a + b, 0) }; });
    if (auto) rows.sort((a, b) => b.n - a.n);
    document.querySelectorAll('#mix-mode button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === mixMode)));
    const used = parts.map((_, k) => rows.some(x => x.v[k]));
    $('mix-legend').innerHTML = parts.map(([n, c], k) => used[k] ? `<span><i style="background:${c}"></i>${esc(n)}</span>` : '').join('');
    const name = x => auto && state.sido >= 0 ? S[x.r.si].sgg[x.r.gi] : regLabel(x.r);
    $('cmp-mix').innerHTML = rows.map(x => `<span>${esc(name(x))}</span><span class="bar">${x.v.map((v, k) => v ? `<i style="width:${v / x.n * 100}%;background:${parts[k][1]}" title="${esc(parts[k][0])} ${fmt(v)}곳 (${pct(v, x.n)})">${v / x.n >= .08 ? (v / x.n * 100).toFixed(0) + '%' : ''}</i>` : '').join('')}</span><span class="n">${fmt(x.n)}곳</span>`).join('');
    $('mix-title').textContent = `${auto ? (state.sido < 0 ? '광역별' : `${regionName()} 시군구별`) : '비교 지역별'} 숙박업 ${st ? '영업 상태' : '업종 구성'}`;
    $('mix-note').textContent = (st ? '선택 업종의 영업·휴업·폐업 시설 비율입니다(폐업에는 취소·말소 포함). ' : `선택 업종 중 ${state.status < 0 ? '모든 상태' : ST[state.status]} 시설의 업종 대분류 비율입니다. `)
      + (auto ? '비교 목록에 지역을 담으면 그 지역들만 나란히 봅니다. ' : '') + '막대에 마우스를 올리면 시설 수가 나옵니다.';
    csvSet('cmp-mix', ['지역', ...parts.map(p => p[0]), '합계'], rows.map(x => [name(x), ...x.v, x.n]));
  }
  $('mix-mode').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { mixMode = b.dataset.v; renderMix(); } });
  $('vt-per').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { state.vt.per = b.dataset.v; renderCompare(); } });
  $('vt-kind').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { state.vt.kind = b.dataset.v; renderCompare(); } });

  /* ---------- 한눈에 보기: 지금 고른 지역을 전국과 견준 3~4문장 ----------
     비교 표현은 ±20%를 넘을 때만 "높다/낮다"라고 씁니다. 업종 필터는 따르고, 영업 상태 필터와 관계없이 영업 중 시설 기준입니다. */
  function renderSummary(a, tr) {
    const Y3 = yNow - 3, isNat = !U && state.sido < 0;
    const nat = regStats({ si: -1, gi: -1 }), natT = T.map(() => 0);
    for (const r of cube) if (r[3] === 0 && state.types.has(r[2])) natT[r[2]] += r[5];
    const word = (x, y) => !y ? '' : x > y * 1.2 ? '보다 높습니다' : x < y * .8 ? '보다 낮습니다' : '과 비슷합니다';
    const big = v => v >= 1e8 ? (v / 1e8).toFixed(1) + '억' : fmt(Math.round(v / 1e4)) + '만';
    const pc = (x, d = 1) => (x * 100).toFixed(d) + '%', sg = x => (x >= 0 ? '+' : '') + pc(x);
    const lines = [];
    const N = a.st[0], top = T.map((_, i) => i).filter(i => state.types.has(i)).sort((x, y) => a.stType[y][0] - a.stType[x][0])[0];
    if (!N) { $('summary-title').textContent = `한눈에 보기 · ${regionName()}`; $('summary').innerHTML = '<li>영업 중인 시설이 없습니다.</li>'; return; }
    lines.push(`영업 중 숙소 ${fmt(N)}곳. 가장 많은 업종은 ${T[top].name}(${pc(a.stType[top][0] / N)}${isNat ? '' : `, 전국 ${pc(natT[top] / (nat.st[0] || 1))}`})입니다.`);
    const pop = curPop();
    if (pop) lines.push(`주민등록 인구 ${big(pop)}명(${popYm()}${!U && state.dong >= 0 ? ', 시군구 전체' : ''})${!U && state.dong >= 0 ? '' : `, 주민 1천 명당 영업 숙소 ${(N / (pop / 1e3)).toFixed(1)}곳`}입니다.`);
    if (tr.base) {
      const g = (tr.nw - tr.cl) / tr.base, ng = nat.tr.base ? (nat.tr.nw - nat.tr.cl) / nat.tr.base : null;
      lines.push(`${Y3 + 1}년 이후 신규 ${fmt(tr.nw)}곳·폐업 ${fmt(tr.cl)}곳으로, ${Y3}년 말보다 ${sg(g)} ${g >= 0 ? '늘었습니다' : '줄었습니다'}`
        + (isNat || ng == null ? '.' : ` (전국 ${sg(ng)}, ${g > ng + .05 ? '전국보다 빠름' : g < ng - .05 ? '전국보다 느림' : '전국과 비슷'}).`)
        + (tr.base < 30 ? ' 시설 수가 적어 비율이 크게 흔들릴 수 있습니다.' : ''));
    }
    const cr = a.st[0] + a.st[2] ? a.st[2] / (a.st[0] + a.st[2]) : null, ncr = nat.st[0] + nat.st[2] ? nat.st[2] / (nat.st[0] + nat.st[2]) : null;
    if (cr != null) lines.push(`누적 폐업률 ${pc(cr)}${isNat ? '.' : ` — 전국(${pc(ncr)})${word(cr, ncr)}.`}`);
    // 방문자 대비 공급: 방문자 자료가 시군구까지라 읍·면·동 이하에서는 생략
    const vOf = r => r.gi < 0 ? S[r.si].vis : (S[r.si].visg || [])[r.gi];
    const vp = U ? U.regs.map(vOf).reduce((s, v) => v ? [s[0] + v[0], s[1] + v[1]] : s, [0, 0])
      : isNat ? nat.v : level() <= 2 ? vOf({ si: state.sido, gi: state.sgg }) : null;
    if (VIS && vp && vp[0] && vp[1]) {
      const per = (n, v) => n / (v / 1e6), npo = per(nat.st[0], nat.v[0]), npf = per(nat.st[0], nat.v[1]);
      lines.push(`연간 외지인 ${big(vp[0])}·외국인 ${big(vp[1])} 명(방문자 연인원). 숙소는 외지인 방문자 연인원 100만 명당 ${per(N, vp[0]).toFixed(1)}곳, 외국인 방문자 연인원 100만 명당 ${per(N, vp[1]).toFixed(1)}곳`
        + (isNat ? '입니다.' : `입니다. 외지인 기준으로 전국(${npo.toFixed(1)}곳)${word(per(N, vp[0]), npo)}.`));
    }
    $('summary-title').innerHTML = `한눈에 보기 · ${esc(regionName())}${U ? '' : declBadge(curReg())}`;
    $('summary').innerHTML = lines.map(l => `<li>${esc(l)}</li>`).join('');
  }
  $('summary-copy').onclick = async () => {
    const text = $('summary-title').textContent + '\n' + [...$('summary').children].map(li => '- ' + li.textContent).join('\n');
    try { await navigator.clipboard.writeText(text); $('summary-copy').textContent = '복사됨 ✓'; } catch { prompt('복사하세요', text); }
    setTimeout(() => { $('summary-copy').textContent = '요약 복사'; }, 1500);
  };

  /* ---------- 지역 검색: 광역·시군구 이름(공백 무시, "강원 강릉"도 됨). 코드 = 광역×1000 + (시군구+1) ---------- */
  const regOfCode = c => ({ si: Math.floor(c / 1000), gi: c % 1000 - 1 });
  searchBox($('reg-q'), $('reg-sugg'), q => {
    if (!q) return null;
    const items = S.flatMap((sd, si) => [[si * 1000, sd.name, `${short(sd.name)}|${sd.name}`], ...sd.sgg.map((g, gi) => [si * 1000 + gi + 1, g, `${g}|${short(sd.name)}${g}|${sd.name}${g}`])]);
    const nm = c => items.find(x => x[0] === c)[1], hay = new Map(items.map(x => [x[0], x[2].replace(/\s/g, '')]));
    const all = items.map(x => x[0]).filter(c => hay.get(c).includes(q) || nm(c).includes(q));
    const ids = all.sort((a, b) => nm(b).startsWith(q) - nm(a).startsWith(q) || (a % 1000 === 0) - (b % 1000 === 0) || nm(a).localeCompare(nm(b), 'ko')).slice(0, 12);
    return { ids, html: ids.map((c, k) => { const r = regOfCode(c);
      return `<div class="srow"><button type="button" role="option" data-i="${c}" aria-selected="${k === 0}"><b>${esc(nm(c))}</b><small>${r.gi < 0 ? '광역' : esc(S[r.si].name)}</small></button><button type="button" class="btn add" data-cmp="${c}" title="비교 목록에 담기">＋비교</button></div>`; }).join('')
      + (all.length > ids.length ? `<p class="note">${fmt(all.length - ids.length)}곳 더 있습니다. 더 입력해 좁혀 보세요.</p>` : '') || '<p class="note">맞는 지역이 없습니다.</p>' };
  }, async c => { const r = regOfCode(c); await setSido(r.si); if (r.gi >= 0) setSgg(r.gi); });
  $('reg-sugg').addEventListener('mousedown', e => {
    const b = e.target.closest('button[data-cmp]'); if (!b) return;
    e.preventDefault();
    b.textContent = addCmp(regOfCode(+b.dataset.cmp)) ? '담음 ✓' : state.cmp.length >= 7 ? '7곳까지' : '이미 있음';
  });

  /* ---------- 최근 1년 순증·노후 숙박 (build.py → meta.sido[].r12 / .old) ---------- */
  const r12Of = (si, gi) => { let nw = 0, cl = 0, live = 0;
    for (const [t, a, b, c] of ((S[si].r12 || [])[gi] || [])) if (state.types.has(t)) { nw += a; cl += b; live += c; }
    return { nw, cl, live }; };
  const netRate = x => { const base = x.live - (x.nw - x.cl); return base >= 20 ? (x.nw - x.cl) / base : null; };
  const oldOf = (si, gi) => (S[si].old || [])[gi] || [0, 0, 0];  // [영업 여관·여인숙, 인허가 20년 이상, 30년 이상]
  const pct1 = v => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}%`;
  const CHORO = {
    net: { val: (si, gi) => netRate(r12Of(si, gi)), bins: [-.05, -.01, .01, .05, .15], cols: ['#b2182b', '#ef8a62', '#e5e5e5', '#9ecae1', '#3182bd', '#08306b'],
      labs: ['−5% 미만', '−5~−1%', '±1%', '+1~5%', '+5~15%', '+15% 이상'] },
    old: { val: (si, gi) => { const [n, o] = oldOf(si, gi); return n >= 10 ? o / n : null; }, bins: [.4, .6, .8, .9], cols: ['#fee5d9', '#fcae91', '#fb6a4a', '#de2d26', '#a50f15'],
      labs: ['40% 미만', '40~60%', '60~80%', '80~90%', '90% 이상'] },
    // 20년 기준은 대부분 80~90%라 지역 차이가 잘 안 보여 30년 기준도 둠
    old30: { val: (si, gi) => { const [n, , o3] = oldOf(si, gi); return n >= 10 ? o3 / n : null; }, bins: [.2, .4, .6, .8], cols: ['#fee5d9', '#fcae91', '#fb6a4a', '#de2d26', '#a50f15'],
      labs: ['20% 미만', '20~40%', '40~60%', '60~80%', '80% 이상'] },
    // 시군구 유형(범주): 값이 유형 번호
    typ: { cat: true, val: (si, gi) => (S[si].typ || [])[gi] ?? null, cols: ['#4e79a7', '#f28e2b', '#59a14f', '#e15759', '#b07aa1', '#edc948', '#76b7b2', '#9c755f'],
      get labs() { return meta.typology ? meta.typology.types.map(t => t.name) : []; } },
  };
  let choroFeats = null;
  async function renderChoro() {
    const mode = $('choro-mode').value, on = !!mode && mapReady;
    if (mapReady) ['choro-fill', 'choro-line'].forEach(l => map.setLayoutProperty(l, 'visibility', on ? 'visible' : 'none'));
    $('choro-legend').hidden = !mode;
    if (!on) return;
    const C = CHORO[mode];
    $('choro-legend').innerHTML = C.labs.map((l, i) => `<span><i style="background:${C.cols[i]};border-radius:2px"></i>${l}</span>`).join('') + '<span><i style="background:#bdbdbd;border-radius:2px"></i>자료 적음</span>';
    if (!choroFeats) {
      const feats = [];
      await Promise.all(S.map(async (sd, si) => {
        const a = await (adminCache[si] ||= getJSON(`data/admin/${si}.json`, null));
        sd.sgg.forEach((_, gi) => { for (const l of (a && a.sgg[gi]) || []) if (l.length > 3 && l[0][0] === l.at(-1)[0] && l[0][1] === l.at(-1)[1])
          feats.push({ type: 'Feature', properties: { si, gi }, geometry: { type: 'Polygon', coordinates: [l] } }); });
      }));
      choroFeats = feats;
    }
    const col = v => v == null ? '#bdbdbd' : C.cat ? C.cols[v % C.cols.length] : C.cols[C.bins.filter(b => v >= b).length];
    map.getSource('choro').setData({ type: 'FeatureCollection', features: choroFeats.map(f => ({ ...f, properties: { ...f.properties, c: col(C.val(f.properties.si, f.properties.gi)) } })) });
  }
  function renderChange() {
    const gis = r => gisOf(r) || S[r.si].sgg.map((_, gi) => gi);
    const agg = r => gis(r).reduce((s, gi) => { const x = r12Of(r.si, gi), [n, o, o3] = oldOf(r.si, gi); return { nw: s.nw + x.nw, cl: s.cl + x.cl, live: s.live + x.live, n: s.n + n, o: s.o + o, o3: s.o3 + o3 }; }, { nw: 0, cl: 0, live: 0, n: 0, o: 0, o3: 0 });
    const cur = U ? null : curReg();
    let rows;
    if (U) rows = U.regs.map(r => [regLabel(r), r]);
    else if (!cur || cur.si < 0) rows = S.map((sd, si) => [sd.name, { si, gi: -1 }]);
    else rows = S[cur.si].sgg.map((g, gi) => [g, { si: cur.si, gi }]);
    // 지가변동률(한국부동산원): 광역 또는 시군구 하나일 때만(묶음은 비움)
    const LY = meta.land_year, landOf = r => !LY || r.si < 0 || r.grp != null ? null : r.gi < 0 ? S[r.si].land_sido : (S[r.si].land || [])[r.gi];
    const lp = v => v == null ? '·' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}%`;
    // 30년 이상 여관·여인숙의 개별공시지가 중위값·상업지역 비율(VWorld): 광역 또는 시군구 하나일 때만
    const VY = meta.vworld_year, oldLandOf = r => !VY || r.si < 0 || r.grp != null ? null : r.gi < 0 ? S[r.si].oldland_sido : (S[r.si].oldland || [])[r.gi];
    const won = v => v >= 1e6 ? `${fmt(Math.round(v / 1e4))}만` : v >= 1e5 ? `${(v / 1e4).toFixed(1)}만` : fmt(v);
    rows = rows.map(([nm, r]) => { const a = agg(r); return [nm, r, a, netRate(a), a.n >= 10 ? a.o / a.n : null, landOf(r), oldLandOf(r)]; }).sort((x, y) => (y[3] ?? -9) - (x[3] ?? -9));
    const isCur = r => cur && cur.si === r.si && (cur.gi === r.gi || (r.gi >= 0 && (gisOf(cur) || []).includes(r.gi)));
    $('chg-sub').textContent = `${U ? '선택 지역' : !cur || cur.si < 0 ? '광역' : S[cur.si].name + ' 시군구'}별 · 최근 365일(${meta.updated.slice(0, 10).replace(/-/g, '.')}까지)${state.types.size < T.length ? ' · 선택 업종' : ''} · 순증률 높은 순`;
    $('chg-table').innerHTML = `<thead><tr><th>지역</th><th>영업·휴업</th><th>신규</th><th>폐업</th><th>순증</th><th>순증률</th><th>여관·여인숙</th><th>20년 이상</th><th>30년 이상</th>${VY ? `<th title="인허가 30년 이상 여관·여인숙 필지의 ${VY}년 개별공시지가 중위값(원/㎡)">30년+ 공시지가</th><th title="인허가 30년 이상 여관·여인숙 중 상업지역에 있는 비율">30년+ 상업지역</th>` : ''}${LY ? `<th>지가변동률 ${LY}</th>` : ''}</tr></thead><tbody>`
      + rows.map(([nm, r, a, nr, od, lv, ol]) => `<tr${isCur(r) ? ' class="sum"' : ''}><td>${esc(nm)}</td><td>${fmt(a.live)}</td><td>${fmt(a.nw)}</td><td>${fmt(a.cl)}</td><td>${a.nw - a.cl >= 0 ? '+' : '−'}${fmt(Math.abs(a.nw - a.cl))}</td>`
        + `<td style="color:${nr == null ? '' : nr > .01 ? 'var(--ok)' : nr < -.01 ? 'var(--closed)' : ''}">${nr == null ? '·' : pct1(nr)}</td><td>${fmt(a.n)}</td><td>${od == null ? '·' : Math.round(od * 100) + '%'}</td><td>${a.n >= 10 ? Math.round(a.o3 / a.n * 100) + '%' : '·'}</td>${VY ? `<td>${ol ? won(ol[0]) : '·'}</td><td>${ol && ol[2] >= 5 ? Math.round(ol[3] / ol[2] * 100) + '%' : '·'}</td>` : ''}${LY ? `<td>${lp(lv)}</td>` : ''}</tr>`).join('') + '</tbody>';
    csvSet('chg-table', ['지역', '영업·휴업', '최근1년 신규', '최근1년 폐업', '순증', '순증률(%)', '여관·여인숙 영업', '그중 인허가 20년 이상', '그중 인허가 30년 이상',
      ...(VY ? [`30년 이상 공시지가 중위(원/㎡, ${VY})`, '30년 이상 공시지가 있는 곳', '30년 이상 용도지역 확인된 곳', '그중 상업지역'] : []), ...(LY ? [`지가변동률 ${LY}(%)`] : [])],
      rows.map(([nm, , a, nr, , lv, ol]) => [nm, a.live, a.nw, a.cl, a.nw - a.cl, nr == null ? '' : +(nr * 100).toFixed(2), a.n, a.o, a.o3, ...(VY ? ol || ['', '', '', ''] : []), ...(LY ? [lv ?? ''] : [])]));
  }

  /* ---------- 공급 vs 수요 증가율: 시군구별 연말 재고(build.py → meta.sido[].stk) × 데이터랩 방문자 연인원(visits.json) ---------- */
  let sdKind = 't', sdUnit = 'n';  // sdKind: 't' = 외지인 + 외국인, '1' = 외국인만 / sdUnit: 'n' = 시설 수, 'r' = 객실 수
  const SD_MIN = 30;  // 시작 연도 재고가 이보다 적으면 증가율이 크게 튀어 차트에서 빼고 표에서는 비움
  function renderSD() {
    const Y = meta.stock_years, P = visits && Y ? visPeriods('y') : null;
    // 끝 연도 = 방문자 자료가 1년 다 찬 마지막 해, 시작 = 그 2년 전
    const y1 = P ? Y.filter(y => { const j = P.keys.indexOf(String(y)); return j >= 0 && !P.partial[j]; }).at(-1) : null, y0 = y1 - 2;
    const ok = !!y1 && Y.includes(y0);
    $('sd-sec').hidden = !ok; if (!ok) return;
    $('sd-unit').querySelector('[data-v="r"]').disabled = !meta.room_cov; if (!meta.room_cov) sdUnit = 'n';
    const k0 = Y.indexOf(y0) + 1, k1 = Y.indexOf(y1) + 1, j0 = P.keys.indexOf(String(y0)), j1 = P.keys.indexOf(String(y1));
    // 객실 기준에서는 객실 칸이 없는 업종(관광펜션·야영장)을 뺌. st = [시작 시설 수, 끝 시설 수, 시작 값, 끝 값](값 = 시설 수 또는 객실 수)
    const cov = meta.room_cov || [], useT = t => state.types.has(t) && (sdUnit === 'n' || cov[t] > 0), off = sdUnit === 'r' ? Y.length : 0;
    const stock = r => (r.si < 0 ? S.flatMap((sd, si) => sd.sgg.map((_, gi) => [si, gi])) : (gisOf(r) || S[r.si].sgg.map((_, gi) => gi)).map(gi => [r.si, gi]))
      .reduce((a, [si, gi]) => { for (const c of (S[si].stk || [])[gi] || []) if (useT(c[0])) { a[0] += c[k0]; a[1] += c[k1]; a[2] += c[k0 + off] || 0; a[3] += c[k1 + off] || 0; } return a; }, [0, 0, 0, 0]);
    const dem = r => { const v = visOf(r); if (!v) return null;
      const yr = j => { const xs = P.idx[j].map(i => sdKind === 't' ? (v[0][i] == null || v[1][i] == null ? null : v[0][i] + v[1][i]) : v[1][i]); return xs.some(x => x == null) ? null : xs.reduce((a, b) => a + b, 0); };
      const a = yr(j0), b = yr(j1); return a && b != null ? [a, b] : null; };
    const calc = r => { const st = stock(r), d = dem(r), gs = st[0] >= SD_MIN && st[2] ? st[3] / st[2] - 1 : null, gd = d ? d[1] / d[0] - 1 : null;
      return { ...r, st, d, gs, gd, gap: gs != null && gd != null ? gs - gd : null }; };
    const cur = U ? null : curReg();
    // 방문객이 묶음 단위로만 있는 곳(인천 옛 중·동·서구)은 묶음을 점 하나로
    const all = S.flatMap((sd, si) => [...sd.sgg.map((_, gi) => calc({ si, gi })), ...(sd.groups || []).map((g, grp) => g.own ? calc({ si, gi: -1, grp }) : null).filter(Boolean)]),
      pts = all.filter(p => p.gap != null);
    const isSel = p => cur && cur.si === p.si && (cur.gi < 0 && cur.grp == null || (p.grp != null ? gisOf(p).includes(cur.gi) : cur.gi === p.gi || (gisOf(cur) || []).includes(p.gi)));
    const ptName = p => p.grp != null ? S[p.si].groups[p.grp].name : S[p.si].sgg[p.gi];
    const kindName = sdKind === 't' ? '외지인+외국인 방문' : '외국인 방문';
    document.querySelectorAll('#sd-kind button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === sdKind)));
    document.querySelectorAll('#sd-unit button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === sdUnit)));
    const unitName = sdUnit === 'r' ? '객실 수' : '숙소 수';
    $('sd-sub').textContent = `${y0}년 말 → ${y1}년 말 ${unitName} vs ${y0}년 → ${y1}년 ${kindName} · 시군구 ${pts.length}곳${state.types.size < T.length ? ' · 선택 업종' : ''} · 기준선: 0%와 두 증가율이 같은 점선(평균선 아님), ◆ = 전국 전체`;
    // 객실 수 기재율: 고른 업종의 전국 영업 시설 가운데 객실 수가 적힌 비율(빈 값은 업종 중앙값으로 채움)
    if (sdUnit === 'r') { let n = 0, w = 0; T.forEach((_, t) => { if (!useT(t)) return; const c = S.reduce((a, sd) => a + sd.stk.reduce((b, g) => b + ((g.find(x => x[0] === t) || [])[k1] || 0), 0), 0); n += c; w += c * cov[t]; });
      $('sd-unit-note').textContent = `객실 수가 적힌 시설 ${n ? Math.round(w / n * 100) : 0}% · 빈 칸은 같은 업종의 중앙값으로 채웠고, 객실 칸이 없는 관광펜션업·야영장은 뺐습니다.`; }
    else $('sd-unit-note').textContent = '';
    // 지표 카드: 고른 지역과 전국
    const me = calc(cur && cur.si >= 0 ? cur : { si: -1, gi: -1 }), nat = calc({ si: -1, gi: -1 }), pp = v => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}%p`;
    const rate = (a, b) => a ? pct1(b / a - 1) : '-', sq = v => fmt(Math.round(v));
    const higher = pts.filter(p => me.gap != null && p.gap > me.gap).length;
    $('sd-kpis').innerHTML = [
      [rate(me.st[2], me.st[3]), `${unitName} ${sq(me.st[2])} → ${sq(me.st[3])} (${regionName()})`],
      [me.d ? rate(...me.d) : '-', `${kindName} ${me.d ? `${fmt(Math.round(me.d[0] / 1e4))}만 → ${fmt(Math.round(me.d[1] / 1e4))}만` : '자료 없음'}`],
      [me.st[2] && me.d ? pp((me.st[3] / me.st[2] - 1) - (me.d[1] / me.d[0] - 1)) : '-', `${unitName} 증가율 − 방문 증가율${cur && cur.gi >= 0 && me.gap != null ? ` (전국 ${pts.length}곳 중 ${higher + 1}위)` : ''}`],
      [`${rate(nat.st[2], nat.st[3])} · ${nat.d ? rate(...nat.d) : '-'}`, `전국 ${unitName} · 방문 증가율`],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${k[1]}</span></div>`).join('');
    // 산점도: 대각선(숙소 증가율 = 방문 증가율) 아래는 숙소가 방문보다 빨리 늘어난 곳
    const q = (xs, f) => { const v = [...xs].sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.max(0, Math.round(f * (v.length - 1))))]; };
    // 가로·세로 축 범위는 따로(2~98백분위, 0 포함): 숙소 증가율이 방문 증가율보다 훨씬 넓게 퍼져 있음
    const dom = xs => { const lo = Math.min(0, q(xs, .02)), hi = Math.max(0, q(xs, .98)), pad = (hi - lo) * .06 || .1; return [lo - pad, hi + pad]; };
    const [xa, xb] = dom(pts.map(p => p.gs)), [ya, yb] = dom(pts.map(p => p.gd));
    const W = 900, H = 460, L = 56, R = 16, Tp = 30, B = 40, iw = W - L - R, ih = H - Tp - B;
    const Xr = v => L + (v - xa) / (xb - xa) * iw, Yr = v => Tp + ih - (v - ya) / (yb - ya) * ih;
    const X = v => Xr(Math.min(xb, Math.max(xa, v))), Yp = v => Yr(Math.min(yb, Math.max(ya, v)));
    const out = p => p.gs < xa || p.gs > xb || p.gd < ya || p.gd > yb;
    const tick = (a, b) => ([1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find(v => v >= (b - a) * 100 / 6) || 1000) / 100;  // 눈금 6개 안팎
    const m = Math.min(xa, ya), M = Math.max(xb, yb);
    let g = `<defs><clipPath id="sd-clip"><rect x="${L}" y="${Tp}" width="${iw}" height="${ih}"/></clipPath></defs>`
      + `<g clip-path="url(#sd-clip)"><polygon points="${Xr(m)},${Yr(m)} ${Xr(M)},${Yr(M)} ${Xr(M)},${Yr(m)}" fill="var(--closed)" opacity=".06"/>`
      + `<line x1="${Xr(m)}" y1="${Yr(m)}" x2="${Xr(M)}" y2="${Yr(M)}" stroke="var(--muted)" stroke-dasharray="4 4"/></g>`;
    const ty = tick(ya, yb), tx = tick(xa, xb), pc = v => `${Math.round(v * 100)}%`;
    for (let v = Math.ceil(ya / ty) * ty; v <= yb + 1e-9; v += ty) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Yr(v)}" y2="${Yr(v)}"/><text x="${L - 8}" y="${Yr(v) + 4}" text-anchor="end">${pc(v)}</text>`;
    for (let v = Math.ceil(xa / tx) * tx; v <= xb + 1e-9; v += tx) g += `<text x="${Xr(v)}" y="${H - 22}" text-anchor="middle">${pc(v)}</text>`;
    g += `<line x1="${Xr(0)}" x2="${Xr(0)}" y1="${Tp}" y2="${Tp + ih}" stroke="var(--muted)" stroke-width=".8"/><line x1="${L}" x2="${W - R}" y1="${Yr(0)}" y2="${Yr(0)}" stroke="var(--muted)" stroke-width=".8"/>`;
    const lab = (x, y, t, a) => `<text x="${x}" y="${y}" text-anchor="${a}" style="font-size:12px;font-weight:700;fill:var(--muted)">${t}</text>`;
    g += lab(W - R - 4, Tp + ih - 8, '숙소가 방문보다 빨리 늘어난 곳', 'end') + lab(L + 6, Tp + 14, '방문이 숙소보다 빨리 늘어난 곳', 'start');
    g += `<text x="${L + iw / 2}" y="${H - 4}" text-anchor="middle">${unitName} 증가율 (${y0}→${y1}년 말) →</text><text x="${L - 40}" y="12" text-anchor="start">↑ ${kindName} 증가율 (${y0}→${y1}년)</text>`;
    const dot = (p, i, sel) => `<circle data-i="${i}" cx="${X(p.gs)}" cy="${Yp(p.gd)}" r="${sel ? 6.5 : 4}" fill="${out(p) ? 'none' : sel ? 'var(--c1)' : 'var(--c0)'}" stroke="${sel ? (out(p) ? 'var(--c1)' : '#fff') : out(p) ? 'var(--c0)' : 'none'}" stroke-width="1.5"${sel ? '' : ' opacity=".4"'}/>`;
    pts.forEach((p, i) => { if (!isSel(p)) g += dot(p, i, false); });
    pts.forEach((p, i) => { if (isSel(p)) g += dot(p, i, true) + `<text x="${X(p.gs) + 9}" y="${Yp(p.gd) + 4}" style="font-size:12px;font-weight:700;fill:var(--fg)">${esc(ptName(p))}</text>`; });
    if (nat.gs != null && nat.gd != null) { const nx = X(nat.gs), ny = Yp(nat.gd);
      g += `<path d="M${nx} ${ny - 8}L${nx + 8} ${ny}L${nx} ${ny + 8}L${nx - 8} ${ny}Z" fill="var(--fg)" stroke="#fff" stroke-width="1.5"/><text x="${nx + 11}" y="${ny - 6}" style="font-size:12px;font-weight:700;fill:var(--fg)">전국</text>`; }
    $('sd-chart').innerHTML = g;
    const svg = $('sd-chart'), tip = $('sd-tip'), wrap = svg.parentElement;
    svg.onmousemove = e => { const c = e.target.closest('circle[data-i]'); if (!c) { tip.hidden = true; return; } const p = pts[+c.dataset.i];
      tip.innerHTML = `<b>${esc(regLabel(p))}</b><br>${unitName} ${sq(p.st[2])} → ${sq(p.st[3])} (${pct1(p.gs)})<br>${kindName} ${pct1(p.gd)}<br>차이 ${pp(p.gap)}${out(p) ? '<br><small>축 밖 값이라 가장자리에 빈 원으로 표시</small>' : ''}`; tip.hidden = false;
      const b = wrap.getBoundingClientRect(); tip.style.left = Math.min(e.clientX - b.left + 14, b.width - tip.offsetWidth - 4) + wrap.scrollLeft + 'px'; tip.style.top = Math.max(0, Math.min(e.clientY - b.top + 10, b.height - tip.offsetHeight - 4)) + 'px'; };
    svg.onmouseleave = () => { tip.hidden = true; };
    svg.onclick = async e => { const c = e.target.closest('circle[data-i]'); if (!c) return; const p = pts[+c.dataset.i]; if (state.sido !== p.si) await setSido(p.si); if (p.grp != null) setGroup(p.grp); else setSgg(p.gi); };
    // 표: 고른 광역(없으면 전국)의 시군구, 숙소가 방문보다 빨리 는 폭 큰 순
    const rows = all.filter(p => !cur || cur.si < 0 || p.si === cur.si).sort((a, b) => (b.gap ?? -9) - (a.gap ?? -9));
    $('sd-title').textContent = `${cur && cur.si >= 0 ? S[cur.si].name : '전국'} 시군구: ${unitName} 증가율 − 방문 증가율 큰 순`;
    const man = v => v == null ? '·' : fmt(Math.round(v / 1e4));
    const uh = sdUnit === 'r' ? '객실' : '숙소';
    $('sd-table').innerHTML = `<thead><tr><th>지역</th><th>${uh} ${y0}</th><th>${uh} ${y1}</th><th>증가율</th><th>방문 ${y0}(만)</th><th>방문 ${y1}(만)</th><th>증가율</th><th>차이</th></tr></thead><tbody>`
      + rows.map(p => `<tr${isSel(p) ? ' class="sum"' : ''}><td>${esc(regLabel(p))}</td><td>${fmt(Math.round(p.st[2]))}</td><td>${fmt(Math.round(p.st[3]))}</td><td>${p.gs == null ? '·' : pct1(p.gs)}</td><td>${man(p.d && p.d[0])}</td><td>${man(p.d && p.d[1])}</td><td>${p.gd == null ? '·' : pct1(p.gd)}</td>`
        + `<td style="color:${p.gap == null ? '' : p.gap > .1 ? 'var(--closed)' : p.gap < -.1 ? 'var(--ok)' : ''}">${p.gap == null ? '·' : pp(p.gap)}</td></tr>`).join('') + '</tbody>';
    csvSet('sd-table', ['지역', `${uh} ${y0}년 말`, `${uh} ${y1}년 말`, `${unitName} 증가율(%)`, `${kindName} ${y0}`, `${kindName} ${y1}`, '방문 증가율(%)', '차이(%p)'],
      rows.map(p => [regLabel(p), Math.round(p.st[2]), Math.round(p.st[3]), p.gs == null ? '' : +(p.gs * 100).toFixed(2), p.d ? p.d[0] : '', p.d ? p.d[1] : '', p.gd == null ? '' : +(p.gd * 100).toFixed(2), p.gap == null ? '' : +(p.gap * 100).toFixed(2)]));
  }
  /* ---------- 호텔 운영 지표: 한국호텔업협회 호텔업 운영현황(site/hotel_ops.csv, 연도 × 시도 × 시군구 × 등급) ---------- */
  let hoRows = null, hoMet = 'occ';
  const HO_SIDO = { 서울특별시: ['서울'], 부산광역시: ['부산'], 대구광역시: ['대구'], 인천광역시: ['인천'], 대전광역시: ['대전'], 울산광역시: ['울산'], 세종특별자치시: ['세종'], 경기도: ['경기'],
    강원특별자치도: ['강원'], 충청북도: ['충북'], 충청남도: ['충남'], 전북특별자치도: ['전북'], 경상북도: ['경북'], 경상남도: ['경남'], 제주특별자치도: ['제주'], 전남광주통합특별시: ['광주', '전남'] };
  const HO_ORDER = ['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주'];
  const HO_GRADES = ['5성', '4성', '3성', '2성', '1성', '미등급', '호스텔'], HO_MIN = 3;  // 응답 호텔이 HO_MIN곳 미만이면 개별 업체 값
  fetch(V ? `hotel_ops.csv?v=${V}` : 'hotel_ops.csv').then(r => r.ok ? r.text() : '').then(t => {
    const [head, ...ls] = t.trim().split('\n').map(l => l.split(','));
    if (!ls.length) return;
    hoRows = ls.map(l => Object.fromEntries(head.map((h, i) => [h, i < 4 ? l[i] : l[i] === '' || l[i] == null ? null : +l[i]])));
    renderHotel(); renderType(); renderScen(); render3T();
  }).catch(() => {});
  function renderHotel() {
    $('ho-sec').hidden = !hoRows; if (!hoRows) return;
    const years = [...new Set(hoRows.map(r => r.year))].sort(), yN = years.at(-1), ix = new Map(hoRows.map(r => [`${r.year}|${r.sido}|${r.sgg}|${r.grade}`, r]));
    const get = (y, sido, sgg, g) => ix.get(`${y}|${sido}|${sgg}|${g}`);
    const cur = U ? null : curReg(), sidos = cur && cur.si >= 0 ? HO_SIDO[S[cur.si].name] || [] : null;
    const selSgg = cur && cur.si >= 0 && cur.gi >= 0 ? S[cur.si].sgg[cur.gi] : null;
    const M = { occ: ['객실 이용률', '%', v => v.toFixed(1)], adr: ['평균 요금', '원', v => fmt(Math.round(v))], revpar: ['객실당 수입', '원', v => fmt(Math.round(v))], fr: ['외국인 숙박객 비율', '%', v => v.toFixed(1)] };
    const [mName, mUnit, mFmt] = M[hoMet];
    const cell = r => { if (!r || r[hoMet] == null) return '<td>·</td>'; const few = r.n < HO_MIN, hot = hoMet === 'occ' && !few && r.occ >= 75;
      return `<td style="${few ? 'color:var(--muted)' : hot ? 'color:var(--closed);font-weight:700' : ''}">${mFmt(r[hoMet])}${few ? '*' : ''}</td>`; };
    const diff = (a, b) => { if (!a || !b || a[hoMet] == null || b[hoMet] == null || a.n < HO_MIN || b.n < HO_MIN) return ['·', '']; const d = b[hoMet] - a[hoMet];
      return mUnit === '%' ? [`${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}%p`, +d.toFixed(2)] : a[hoMet] ? [pct1(d / a[hoMet]), +(d / a[hoMet] * 100).toFixed(2)] : ['·', '']; };
    // 지역 표: 전국이면 전국 + 시도, 시도를 고르면 그 시도 합계 + 시군구(전남광주는 원자료의 광주·전남 둘 다)
    const regs = sidos ? sidos.flatMap(sd => [[sd, ''], ...[...new Set(hoRows.filter(r => r.sido === sd && r.sgg && r.grade === '전체').map(r => r.sgg))].sort().map(g => [sd, g])])
      : [['전국', ''], ...HO_ORDER.map(sd => [sd, ''])];
    const label = ([sd, g]) => g ? (sidos.length > 1 ? `${sd} ${g}` : g) : sd === '전국' ? '전국' : `${sd}${sidos ? ' 전체' : ''}`;
    const cov = ([sd, g]) => { const a = get(yN, sd, g, '전체'), reg = g ? null : get(yN, sd, '', '등록'); return a && reg && reg.rooms ? Math.round(a.rooms / reg.rooms * 100) : null; };
    $('ho-sub').textContent = `한국호텔업협회 호텔업 운영현황 ${years[0]}~${yN}년 · ${regionName()} · 붉은 굵은 숫자는 이용률 75% 이상, *는 응답 호텔 ${HO_MIN}곳 미만`;
    $('ho-title').textContent = `${sidos ? sidos.join('·') + ' 시군구' : '시도'}별 ${mName}(${mUnit})`;
    $('ho-table').innerHTML = `<thead><tr><th>지역</th>${years.map(y => `<th>${y}</th>`).join('')}<th>${years[0]}→${yN}</th><th>응답 호텔 ${yN}</th><th>응답 객실</th><th>응답률</th></tr></thead><tbody>`
      + regs.map(rg => { const a = get(yN, rg[0], rg[1], '전체'), c = cov(rg);
        return `<tr${!rg[1] || rg[1] === selSgg ? ' class="sum"' : ''}><td>${esc(label(rg))}</td>${years.map(y => cell(get(y, rg[0], rg[1], '전체'))).join('')}<td>${diff(get(years[0], rg[0], rg[1], '전체'), a)[0]}</td>`
          + `<td>${a ? fmt(a.n) : '·'}</td><td>${a ? fmt(a.rooms) : '·'}</td><td>${c == null ? '·' : c + '%'}</td></tr>`; }).join('') + '</tbody>';
    csvSet('ho-table', ['지역', ...years.map(y => `${mName} ${y}(${mUnit})`), `${years[0]}→${yN} 변화`, `응답 호텔 ${yN}`, `응답 객실 ${yN}`, '응답률(%)'],
      regs.map(rg => { const a = get(yN, rg[0], rg[1], '전체'); return [label(rg), ...years.map(y => get(y, rg[0], rg[1], '전체')?.[hoMet] ?? ''), diff(get(years[0], rg[0], rg[1], '전체'), a)[1], a ? a.n : '', a ? a.rooms : '', cov(rg) ?? '']; }));
    // 지표 카드와 등급 표의 대상: 고른 시군구가 원자료에 있으면 그 시군구, 없으면 시도(전남광주는 옛 광주 구·광주시 묶음이면 광주, 그 밖은 전남), 전국
    const gwj = sidos && sidos.length > 1 ? (S[cur.si].groups || []).find(g => g.name === '광주시') : null;
    const inGwj = !!gwj && (cur.grp != null ? S[cur.si].groups[cur.grp] === gwj : gwj.gis.includes(cur.gi));
    const focus = !sidos || !sidos.length ? ['전국', ''] : (selSgg && sidos.map(sd => [sd, selSgg]).find(k => get(yN, k[0], k[1], '전체'))) || [inGwj ? '광주' : sidos.at(-1), ''];
    const fName = focus[1] ? `${focus[0]} ${focus[1]}` : focus[0], f0 = get(years[0], ...focus, '전체'), fN = get(yN, ...focus, '전체');
    $('ho-kpis').innerHTML = Object.entries(M).map(([k, [nm, un, f]]) => [fN && fN[k] != null ? f(fN[k]) + (un === '%' ? '%' : '원') + (fN.n < HO_MIN ? '*' : '') : '-',
      `${nm} ${yN} (${fName})${f0 && f0[k] != null ? ` · ${years[0]}년 ${f(f0[k])}${un === '%' ? '%' : '원'}${f0.n < HO_MIN ? '*' : ''}` : ''}`]).map(k => `<div class="kpi"><b>${k[0]}</b><span>${esc(k[1])}</span></div>`).join('');
    $('ho-gtitle').textContent = `${fName} 등급별 ${mName}(${mUnit})`;
    $('ho-grade').innerHTML = `<thead><tr><th>등급</th>${years.map(y => `<th>${y}</th>`).join('')}<th>${years[0]}→${yN}</th><th>응답 호텔 ${yN}</th><th>응답 객실</th></tr></thead><tbody>`
      + ['전체', ...HO_GRADES].map(g => { const a = get(yN, ...focus, g);
        return `<tr${g === '전체' ? ' class="sum"' : ''}><td>${g}</td>${years.map(y => cell(get(y, ...focus, g))).join('')}<td>${diff(get(years[0], ...focus, g), a)[0]}</td><td>${a ? fmt(a.n) : '·'}</td><td>${a ? fmt(a.rooms) : '·'}</td></tr>`; }).join('') + '</tbody>';
    csvSet('ho-grade', ['등급', ...years.map(y => `${mName} ${y}(${mUnit})`), `${years[0]}→${yN} 변화`, `응답 호텔 ${yN}`, `응답 객실 ${yN}`],
      ['전체', ...HO_GRADES].map(g => { const a = get(yN, ...focus, g); return [g, ...years.map(y => get(y, ...focus, g)?.[hoMet] ?? ''), diff(get(years[0], ...focus, g), a)[1], a ? a.n : '', a ? a.rooms : '']; }));
  }
  /* ---------- 시도 수급 유형: 호텔 이용률·요금(hotel_ops.csv) × 방문자 연인원(visits.json) × 숙박 비중 지수(kto_index.json) × 객실 재고(meta.stk) ---------- */
  // 규칙은 위에서부터 처음 맞는 하나(주 유형). 기준값은 TY에 모아 두고 화면 설명도 여기서 만듦
  const TY = { y0: '2022', y1: '2024', hot: 75, low: 55, mid: 65, spread: 25, top: 65 };
  const TY_TYPES = {
    b: ['병목형', 'var(--closed)', `객실 이용률 ${TY.hot}% 이상이고 평균 요금이 전국보다 빨리 올랐다`, '수요가 공급을 앞지름. 용도변경·유휴 건물 전환, 중저가 객실 공급, 도시민박 등 대체 숙박 활용'],
    m: ['미스매치형', '#b7791f', `전체 이용률 ${TY.low}~${TY.hot}%, 등급 간 이용률 차이 ${TY.spread}%p 이상이고 가장 잘 차는 등급이 ${TY.top}% 이상`, '양보다 구성 문제. 빈 등급의 리모델링·업종 전환, 찬 등급 위주 공급'],
    o: ['유출형', '#2b6cb0', `방문자 증가율이 시도 중앙값 이상인데 숙박 비중 지수가 중앙값 미만이고 이용률이 ${TY.mid}% 미만`, '찾아오지만 묵지 않음. 야간·체류 콘텐츠, 인접 숙박 거점과 교통 연계'],
    d: ['수요부족형', 'var(--muted)', `객실 이용률 ${TY.low}% 미만`, '지어도 안 참. 신규 공급 지원보다 수요 창출, 기존 시설 전환·정리'],
    s: ['여유형', 'var(--ok)', '위 어디에도 해당하지 않음', '뚜렷한 부족·과잉 신호 없음. 추이 관찰'] };
  let tyLast = null;  // renderType의 시도 유형 결과(3T 상황판의 공급 부족 신호가 씀)
  const TY_GJ = new Set(['광산구', '남구', '동구', '북구', '서구']);  // 전남광주통합특별시 안의 옛 광주광역시 구
  function tyRegion(old) {  // 호텔 자료의 옛 시도 이름 → [{si, gis|null}]
    const si = S.findIndex(x => (HO_SIDO[x.name] || []).includes(old)); if (si < 0) return null;
    if (HO_SIDO[S[si].name].length === 1) return { si, gis: null };
    return { si, gis: S[si].sgg.map((g, gi) => (TY_GJ.has(g) === (old === '광주')) ? gi : -1).filter(gi => gi >= 0) };
  }
  function renderType() {
    const ok = hoRows && visits && meta.stock_years; $('ty-sec').hidden = !ok; if (!ok) return;
    const get = (y, sd, g = '전체') => hoRows.find(r => r.year === y && r.sido === sd && r.sgg === '' && r.grade === g);
    const qi = y => visits.q.map((k, i) => k.startsWith(y) ? i : -1).filter(i => i >= 0);
    const visSum = (rg, y) => { const arrs = rg.gis ? rg.gis.map(gi => visits.sgg[rg.si][gi]).filter(Boolean) : [visits.sido[rg.si]];
      let t = 0; for (const a of arrs) for (const i of qi(y)) { if (a[0][i] == null || a[1][i] == null) return null; t += a[0][i] + a[1][i]; } return t; };
    let K = null; try { K = kix; } catch (e) { /* kto_index 블록이 아직 실행 전 */ }
    const kj = K ? K.ix.findIndex(x => x[0] === '2102') : -1;
    const stay = rg => { if (kj < 0) return null; const keys = rg.gis ? rg.gis.map(gi => `${rg.si}:${gi}`) : [String(rg.si)];
      const xs = keys.map(k => K.v[k] && K.v[k][kj].slice(-12).filter(x => x != null)).filter(a => a && a.length).map(a => a.reduce((p, c) => p + c, 0) / a.length);
      return xs.length ? xs.reduce((p, c) => p + c, 0) / xs.length : null; };
    const SY = meta.stock_years, rIx = y => 1 + SY.length + SY.indexOf(+y);
    const rooms = (rg, y) => { if (!SY.includes(+y)) return null; let t = 0;
      (rg.gis || S[rg.si].stk.map((_, gi) => gi)).forEach(gi => (S[rg.si].stk[gi] || []).forEach(r => { t += r[rIx(y)]; })); return t; };
    const nat0 = get(TY.y0, '전국'), nat1 = get(TY.y1, '전국'), natAdr = nat1.adr / nat0.adr - 1;
    const pts = HO_ORDER.map(sd => { const rg = tyRegion(sd), a = get(TY.y0, sd), b = get(TY.y1, sd); if (!rg || !a || !b || b.n < HO_MIN) return null;
      const gs = HO_GRADES.map(g => get(TY.y1, sd, g)).filter(r => r && r.n >= HO_MIN && r.occ != null).sort((p, q) => q.occ - p.occ);
      const v0 = visSum(rg, TY.y0), v1 = visSum(rg, TY.y1), r0 = rooms(rg, TY.y0), r1 = rooms(rg, TY.y1);
      return { sd, rg, occ: b.occ, dOcc: b.occ - a.occ, dAdr: b.adr / a.adr - 1, top: gs[0], bot: gs.at(-1), spread: gs.length > 1 ? gs[0].occ - gs.at(-1).occ : null,
        dVis: v0 && v1 ? v1 / v0 - 1 : null, stay: stay(rg), dRoom: r0 && r1 ? r1 / r0 - 1 : null, cov: get(TY.y1, sd, '등록') ? b.rooms / get(TY.y1, sd, '등록').rooms : null }; }).filter(Boolean);
    const med = xs => { const v = xs.filter(x => x != null).sort((a, b) => a - b); return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : null; };
    const mVis = med(pts.map(p => p.dVis)), mStay = med(pts.map(p => p.stay));
    for (const p of pts) {
      const hit = { b: p.occ >= TY.hot && p.dAdr >= natAdr,
        m: p.occ >= TY.low && p.occ < TY.hot && p.spread != null && p.spread >= TY.spread && p.top.occ >= TY.top,
        o: p.dVis != null && p.stay != null && p.dVis >= mVis && p.stay < mStay && p.occ < TY.mid,
        d: p.occ < TY.low };
      p.ty = ['b', 'm', 'o', 'd'].find(k => hit[k]) || 's';
      p.also = ['m', 'o'].filter(k => k !== p.ty && hit[k]).concat(p.ty !== 'm' && p.spread != null && p.spread >= TY.spread && p.top.occ >= TY.top && !hit.m ? ['g'] : []);
    }
    tyLast = pts;
    const cur = U ? null : curReg(), sel = cur && cur.si >= 0 ? HO_SIDO[S[cur.si].name] || [] : [];
    const pp = v => v == null ? '·' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%p`, pc = v => v == null ? '·' : pct1(v);
    const alsoTxt = p => p.also.map(k => k === 'g' ? `등급 양극화(${p.top.grade} ${p.top.occ.toFixed(0)}% / ${p.bot.grade} ${p.bot.occ.toFixed(0)}%)` : TY_TYPES[k][0] + ' 신호').join(', ');
    $('ty-sub').textContent = `${TY.y1}년 호텔 객실 이용률·${TY.y0}→${TY.y1}년 요금·방문자 변화와 최근 12개월 숙박 비중 지수로 시도를 다섯 유형으로 나눔 · 전국 평균 요금 ${pc(natAdr)}`;
    $('ty-kpis').innerHTML = Object.entries(TY_TYPES).map(([k, t]) => { const xs = pts.filter(p => p.ty === k);
      return `<div class="kpi"><b style="color:${t[1]}">${t[0]} ${xs.length}</b><span>${xs.length ? esc(xs.map(p => p.sd).join('·')) : '해당 없음'}</span></div>`; }).join('');
    const head = ['시도', '유형', `이용률 ${TY.y1}`, `이용률 변화`, '평균 요금 변화', '등급 차(최고/최저)', `방문자 변화`, '숙박 비중 지수', `객실 재고 변화`, '응답률', '보조 신호'];
    $('ty-table').innerHTML = `<thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>` + pts.map(p => { const t = TY_TYPES[p.ty];
      return `<tr${sel.includes(p.sd) ? ' class="sum"' : ''}><td>${p.sd}</td><td style="color:${t[1]};font-weight:700">${t[0]}</td><td>${p.occ.toFixed(1)}%</td><td>${pp(p.dOcc)}</td>`
        + `<td>${pc(p.dAdr)}</td><td>${p.spread == null ? '·' : `${p.spread.toFixed(0)}%p (${p.top.grade}/${p.bot.grade})`}</td><td>${pc(p.dVis)}</td><td>${p.stay == null ? '·' : p.stay.toFixed(1)}</td>`
        + `<td>${pc(p.dRoom)}</td><td>${p.cov == null ? '·' : Math.round(p.cov * 100) + '%'}</td><td>${esc(alsoTxt(p)) || '·'}</td></tr>`; }).join('') + '</tbody>';
    csvSet('ty-table', ['시도', '유형', `이용률 ${TY.y1}(%)`, '이용률 변화(%p)', '평균 요금 변화(%)', '등급 차(%p)', '최고 등급', '최저 등급', '방문자 변화(%)', '숙박 비중 지수', '객실 재고 변화(%)', '응답률(%)', '보조 신호', '정책 방향'],
      pts.map(p => [p.sd, TY_TYPES[p.ty][0], p.occ, +p.dOcc.toFixed(2), +(p.dAdr * 100).toFixed(2), p.spread == null ? '' : +p.spread.toFixed(2), p.top ? p.top.grade : '', p.bot ? p.bot.grade : '',
        p.dVis == null ? '' : +(p.dVis * 100).toFixed(2), p.stay == null ? '' : +p.stay.toFixed(2), p.dRoom == null ? '' : +(p.dRoom * 100).toFixed(2), p.cov == null ? '' : Math.round(p.cov * 100), alsoTxt(p), TY_TYPES[p.ty][3]]));
    $('ty-note').innerHTML = '유형은 위에서부터 처음 맞는 하나입니다. '
      + Object.values(TY_TYPES).map(t => `<b>${t[0]}</b>: ${t[2]} → ${t[3]}`).join(' · ')
      + `. 지금 중앙값은 방문자 증가율 ${pc(mVis)}, 숙박 비중 지수 ${mStay == null ? '·' : mStay.toFixed(1)}입니다. `
      + '호텔 이용률·요금은 「호텔업 운영현황」 응답 호텔업만(모텔·민박·생활숙박시설 제외) 반영하고, 등급 차는 응답 호텔 3곳 이상인 등급끼리 비교합니다. '
      + '방문자는 한국관광데이터랩 외지인+외국인 방문자 연인원, 숙박 비중 지수는 관광수요지수 세부 지표의 최근 12개월 평균(기간이 호텔 자료와 다름), 객실 재고는 인허가 기록의 연말 영업 객실 합(모든 업종)입니다. '
      + '수도권은 당일 방문이 많아 숙박 비중 지수가 낮게 나오는 구조라 유출형 판정을 그대로 믿기보다 이용률과 함께 보세요. 광주·전남은 통합 전 자료라 옛 광주 구와 나머지로 나눠 계산했고, 지수는 시군구 값의 단순 평균입니다. '
      + '세종은 응답 호텔이 3곳 미만이라 뺐습니다. 기준값은 연구용 가정이며 정책 판단의 근거로 쓰기 전에 다른 자료와 대조하세요.';
  }
  /* ---------- 3천만 명 시나리오: 호텔 운영(hotel_ops.csv) × 방한 외래관광객(arrivals.json) × 외래관광객조사(ivs.json, KOSIS) ---------- */
  // 외국인 숙박 수요만 3천만 명 비율로 늘고 내국인 수요·시도 분포는 그대로라는 가정. 수준은 호텔 운영 실적에서, 구성은 조사에서 씀
  const SC = { target: 3e7, cap: 80 };
  let ivs = null, scSeoul = null;  // scSeoul: 분산 시나리오의 서울 외국인 방문율(%), null이면 조사 값 그대로
  getJSON('data/ivs.json', null).then(d => { ivs = d; renderScen(); render3T(); renderVisAge(); });
  // 호텔 외 영업 숙박시설만(친척·친구 집, 기숙사·연수원, 기타는 숙박업 공급과 무관해 뺌)
  const SC_TYPES = { 게스트하우스호스텔: '게스트하우스·호스텔', 민박펜션: '민박·펜션', 모텔여관: '모텔·여관', 콘도미니엄리조트: '콘도·리조트' };
  function renderScen() {
    const ok = hoRows && arrivals; $('sc-sec').hidden = !ok; if (!ok) return;
    const yH = [...new Set(hoRows.map(r => r.year))].sort().at(-1);  // 호텔 자료 기준 연도
    const mi = arrivals.months.map((m, i) => m.startsWith(yH) ? i : -1).filter(i => i >= 0);
    if (mi.length < 12) { $('sc-sec').hidden = true; return; }
    const A = mi.reduce((p, i) => p + arrivals.total[i], 0), k = SC.target / A;
    const get = (sd, g) => hoRows.find(r => r.year === yH && r.sido === sd && r.sgg === '' && r.grade === g);
    const yI = ivs ? Object.keys(ivs.visit).sort().at(-1) : null, V = yI ? ivs.visit[yI] : null;
    const yLN = ivs && ivs.lodge_nights ? Object.keys(ivs.lodge_nights).sort().at(-1) : null;
    // 분산: 서울 방문율을 scSeoul로 낮추고 빠진 몫을 다른 시도에 지금 방문율 비례로 나눔 → 시도별 외국인 증가 배율
    const vS = V && V['서울'], vO = V ? Object.entries(V).filter(([sd]) => sd !== '서울').reduce((p, q) => p + q[1], 0) : 0;
    if (!vS) scSeoul = null;
    $('sc-seoul').querySelectorAll('button').forEach(b => { b.disabled = !vS && !!b.dataset.v; b.setAttribute('aria-pressed', String((b.dataset.v || null) == (scSeoul == null ? null : String(scSeoul)))); });
    const kOf = sd => scSeoul == null ? k : sd === '서울' ? k * scSeoul / vS : k * (1 + (vS - scSeoul) / vO);
    const pts = HO_ORDER.map(sd => { const a = get(sd, '전체'), reg = get(sd, '등록');
      if (!a || !reg || a.n < HO_MIN || a.occ == null || a.fr == null) return null;
      const kk = kOf(sd), sold = reg.rooms * 365 * a.occ / 100, extra = sold * a.fr / 100 * (kk - 1), need = (sold + extra) / (365 * SC.cap / 100);
      const lo = ivs && ivs.lodge_sido[sd] && ivs.lodge_sido[sd][yI], h = lo && lo['호텔'];
      const other = lo ? Object.entries(lo).filter(([t]) => SC_TYPES[t]).sort((p, q) => q[1] - p[1]) : [];
      // 유형별 객실-박 ∝ 이용 비중 × 그 유형의 숙박 기간(전국 값, 없으면 호텔과 같다고 봄)
      const ln = ivs && ivs.lodge_nights && ivs.lodge_nights[yLN], nr = t => ln && ln[t] && ln['호텔'] ? ln[t] / ln['호텔'] : 1;
      const oSum = other.reduce((p, [t, v]) => p + v * nr(t), 0);
      return { sd, kk, reg: reg.rooms, occ: a.occ, fr: a.fr, occ2: a.occ * (1 + a.fr / 100 * (kk - 1)), extra, need, gap: need - reg.rooms, room80: reg.rooms * (SC.cap - a.occ) / SC.cap,
        visit: yI ? ivs.visit[yI][sd] : null, nights: yI && ivs.nights[yI] ? ivs.nights[yI][sd] : null, h, other,
        extraOther: h ? extra * oSum / h : null }; }).filter(Boolean).sort((p, q) => q.gap - p.gap);
    const cur = U ? null : curReg(), sel = cur && cur.si >= 0 ? HO_SIDO[S[cur.si].name] || [] : [];
    const short = pts.filter(p => p.gap > 0), man = v => fmt(Math.round(v / 1e4));
    $('sc-sub').textContent = `${yH}년 방한 외래관광객 ${man(A)}만 명 → 3천만 명(×${k.toFixed(2)}) · 외국인 숙박만 늘고 내국인은 그대로 · 이용률 ${SC.cap}%를 넘지 않으려면 · 조사 구성비 ${yI || '없음'}년`
      + (scSeoul == null ? '' : ` · 분산: 서울 방문율 ${vS}% → ${scSeoul}%, 다른 시도 외국인 ×${(1 + (vS - scSeoul) / vO).toFixed(2)} 추가`);
    renderScenAbs(pts.filter(p => p.gap > 0), yH, sel);
    renderScenYJ(pts, yH, A);
    $('sc-kpis').innerHTML = [
      [`${fmt(Math.round(short.reduce((p, q) => p + q.gap, 0)))}실`, `호텔 객실이 모자라는 시도 ${short.length}곳의 부족분 합계`],
      [short.length ? esc(short.slice(0, 3).map(p => p.sd).join('·')) : '없음', '부족이 큰 순'],
      ...(pts.find(p => p.sd === '서울') ? [[`${fmt(Math.round(pts.find(p => p.sd === '서울').gap))}실`, `서울 부족분 (지금 등록 호텔 객실 ${fmt(pts.find(p => p.sd === '서울').reg)}실)`]] : []),
      [`${fmt(Math.round(pts.reduce((p, q) => p + (q.extraOther || 0), 0) / 1e4))}만`, '호텔 외 영업 숙박시설로 갈 추가 수요(객실-박 환산, 조사 구성비 기준)'],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${k[1]}</span></div>`).join('');
    $('sc-title').textContent = `시도별 호텔 객실 과부족 (부족 큰 순, ${yH}년 호텔 실적 기준)`;
    const head = ['시도', `등록 호텔 객실 ${yH}`, `이용률 ${yH}`, `지금 ${SC.cap}%까지 남은 객실`, '외국인 비중', '3천만 때 이용률(객실 그대로)', `${SC.cap}% 유지에 필요한 객실`, '과부족(실)',
      `외국인 방문율 ${yI || ''}`, '시도 내 숙박(박)', '호텔 이용 비중', '호텔 외 영업 숙박 주요 유형', '호텔 외 추가 수요(만 객실-박)'];
    const pc = v => v == null ? '·' : v.toFixed(1) + '%';
    $('sc-table').innerHTML = `<thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>` + pts.map(p =>
      `<tr${sel.includes(p.sd) ? ' class="sum"' : ''}><td>${p.sd}</td><td>${fmt(p.reg)}</td><td>${pc(p.occ)}</td><td style="${p.room80 < 0 ? 'color:var(--closed)' : ''}">${p.room80 >= 0 ? '' : '−'}${fmt(Math.abs(Math.round(p.room80)))}</td><td>${pc(p.fr)}</td>`
      + `<td style="${p.occ2 >= 100 ? 'color:var(--closed);font-weight:700' : p.occ2 >= SC.cap ? 'color:var(--closed)' : ''}">${pc(p.occ2)}</td><td>${fmt(Math.round(p.need))}</td>`
      + `<td style="${p.gap > 0 ? 'color:var(--closed);font-weight:700' : 'color:var(--ok)'}">${p.gap > 0 ? '+' : '−'}${fmt(Math.abs(Math.round(p.gap)))}</td>`
      + `<td>${pc(p.visit)}</td><td>${p.nights == null ? '·' : p.nights.toFixed(1)}</td><td>${pc(p.h)}</td>`
      + `<td>${p.other.length ? esc(p.other.slice(0, 2).map(([t, v]) => `${SC_TYPES[t]} ${v.toFixed(1)}%`).join(', ')) : '·'}</td><td>${p.extraOther == null ? '·' : man(p.extraOther)}</td></tr>`).join('') + '</tbody>';
    csvSet('sc-table', ['시도', `등록 호텔 객실 ${yH}`, `이용률 ${yH}(%)`, `지금 ${SC.cap}%까지 남은 객실`, '외국인 비중(%)', '3천만 때 이용률(%)', `${SC.cap}% 유지에 필요한 객실`, '과부족(실)',
      `외국인 방문율 ${yI || ''}(%)`, '시도 내 숙박(박)', '호텔 이용 비중(%)', '호텔 외 영업 숙박 주요 유형', '호텔 외 추가 수요(객실-박)'],
      pts.map(p => [p.sd, p.reg, p.occ, Math.round(p.room80), p.fr, +p.occ2.toFixed(2), Math.round(p.need), Math.round(p.gap), p.visit ?? '', p.nights ?? '', p.h ?? '',
        p.other.slice(0, 2).map(([t, v]) => `${SC_TYPES[t]} ${v}%`).join(', '), p.extraOther == null ? '' : Math.round(p.extraOther)]));
    $('sc-note').innerHTML = `계산: 지금 팔리는 호텔 객실-박 = 그해 말 등록 호텔업 객실 × 365 × 이용률(응답 호텔 값을 등록 객실 전체에 적용). 이 가운데 외국인 비중만큼이 3천만 ÷ ${yH}년 방한 외래관광객(${man(A)}만 명) 배로 늘고, 내국인 몫과 시도별 분포는 그대로라고 가정합니다. `
      + `'3천만 때 이용률'은 객실을 하나도 늘리지 않을 때의 값이고 100%를 넘으면 물리적으로 받을 수 없다는 뜻입니다. 필요한 객실은 이용률 ${SC.cap}%(성수기 여유를 남기는 연구용 가정)를 넘지 않는 객실 수입니다. `
      + '호텔 실적은 「호텔업 운영현황」(관광호텔·가족호텔·호스텔 등 호텔업)이라 일반호텔·생활숙박시설 객실은 빠져 있습니다. 그래서 부족분은 실제보다 크게 나올 수 있고, 일반호텔 등이 그만큼을 받아 줄 여지가 있다는 뜻으로 읽어야 합니다. 외국인 비중은 호텔이 응답한 외국인 숙박객 비율입니다. '
      + `외국인 방문율·시도 내 숙박 기간·숙박시설 구성은 외래관광객조사(한국문화관광연구원, KOSIS)의 ${yI || ''}년 전체 응답 값입니다. 방문율은 복수응답, 숙박 기간은 60박 이상 제외입니다. `
      + '조사 값을 그대로 곱해 만든 외국인 호텔 숙박량은 호텔 실적보다 훨씬 커서, 조사는 수준이 아니라 구성비로만 씁니다. 호텔 외 추가 수요 = 늘어나는 외국인 호텔 객실-박 × Σ(유형 이용 비중 × 유형 숙박 기간) ÷ (호텔 이용 비중 × 호텔 숙박 기간)이고, 유형은 게스트하우스·호스텔, 민박·펜션, 모텔·여관, 콘도·리조트입니다. '
      + (yLN ? `숙박 기간은 외래관광객조사 숙박시설별 숙박 기간(60박 이상 제외, 전국, ${yLN}년: 호텔 ${ivs.lodge_nights[yLN]['호텔']}박${Object.keys(SC_TYPES).filter(t => ivs.lodge_nights[yLN][t] != null).map(t => `, ${SC_TYPES[t]} ${ivs.lodge_nights[yLN][t]}박`).join('')})이고, 객실당 인원은 호텔과 같다고 가정한 대략값입니다. ` : '숙박 기간·객실당 인원이 호텔과 같다고 가정한 대략값입니다. ')
      + '친척·친구 집, 기숙사·연수원, 기타는 숙박업 공급과 무관해 뺐습니다.';
  }
  // 부족분 흡수 경로: 부족한 시도의 인허가 객실 재고(meta.stk, 호텔 자료와 같은 연말)를 부족분 옆에 놓음
  const SC_STOCK = { hotelish: ['일반호텔', '숙박업(생활)'], minbak: ['외국인관광 도시민박업'], motel: ['여관업', '여인숙업'] };
  function renderScenAbs(short, yH, sel) {
    const SY = meta.stock_years || [], yi = SY.indexOf(+yH);
    $('sc-abs-card').hidden = !short.length || yi < 0; if (!short.length || yi < 0) return;
    const tix = names => T.map((t, i) => names.includes(t.name) ? i : -1).filter(i => i >= 0), col = 1 + SY.length + yi;
    const rooms = (rg, names) => { const ix = new Set(tix(names)); let t = 0;
      (rg.gis || S[rg.si].stk.map((_, gi) => gi)).forEach(gi => (S[rg.si].stk[gi] || []).forEach(r => { if (ix.has(r[0])) t += r[col]; })); return Math.round(t); };
    const get = (sd, g) => hoRows.find(r => r.year === yH && r.sido === sd && r.sgg === '' && r.grade === g);
    const rows = short.map(p => { const rg = tyRegion(p.sd); if (!rg) return null;
      // 일반호텔·생활숙박은 같은 시도 미등급 호텔(없으면 시도 전체)과 같은 이용률·외국인 비중이라고 보고, 3천만 때도 80% 밑이면 그 여유만큼 흡수
      const pr = (g => g && g.n >= HO_MIN && g.occ != null && g.fr != null ? g : get(p.sd, '전체'))(get(p.sd, '미등급'));
      const occ2 = pr.occ * (1 + pr.fr / 100 * (p.kk - 1)), hot = rooms(rg, SC_STOCK.hotelish);
      const absorb = Math.min(p.gap, hot * Math.max(0, SC.cap - occ2) / SC.cap), left = p.gap - absorb, mo = rooms(rg, SC_STOCK.motel);
      return { ...p, hot, occ2p: occ2, prName: pr.grade === '미등급' ? '미등급 호텔' : '시도 호텔 전체', absorb, left, minbak: rooms(rg, SC_STOCK.minbak), mo }; }).filter(Boolean);
    const f = v => fmt(Math.round(v));
    const head = ['시도', '호텔 객실 부족', `일반호텔·생활숙박 객실 ${yH}`, '그 객실의 3천만 때 이용률(추정)', '그중 받아 줄 수 있는 몫', '남는 부족', '외국인관광 도시민박 객실', '여관·여인숙 객실', '남는 부족 ÷ 여관·여인숙'];
    $('sc-abs').innerHTML = `<thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>` + rows.map(r =>
      `<tr${sel.includes(r.sd) ? ' class="sum"' : ''}><td>${r.sd}</td><td>${f(r.gap)}</td><td>${f(r.hot)}</td><td>${r.occ2p.toFixed(1)}% (${r.prName} 기준)</td><td>${f(r.absorb)}</td>`
      + `<td style="font-weight:700;color:${r.left > 0 ? 'var(--closed)' : 'var(--ok)'}">${f(r.left)}</td><td>${f(r.minbak)}</td><td>${f(r.mo)}</td><td>${r.mo ? Math.round(r.left / r.mo * 100) + '%' : '·'}</td></tr>`).join('') + '</tbody>';
    csvSet('sc-abs', head, rows.map(r => [r.sd, Math.round(r.gap), r.hot, +r.occ2p.toFixed(2), Math.round(r.absorb), Math.round(r.left), r.minbak, r.mo, r.mo ? +(r.left / r.mo * 100).toFixed(1) : '']));
    $('sc-abs-note').textContent = `객실은 인허가 기록의 ${yH}년 말 영업 객실(빈 칸은 업종 중앙값)입니다. 일반호텔·생활숙박시설은 호텔업 운영현황에 없는 호텔형 객실이라, 같은 시도 미등급 호텔(응답 3곳 미만이면 시도 호텔 전체)과 이용률·외국인 비중이 같다고 보고 3천만 때도 이용률 ${SC.cap}% 밑으로 남는 여유만큼 부족분을 받아 준다고 계산했습니다(실제 이용률 자료가 없어 추정). `
      + '외국인관광 도시민박은 객실 규모만 보여 줍니다(이용률 자료 없음). 여관·여인숙은 외국인이 잘 쓰지 않는 유형(외래관광객조사 모텔·여관 이용 2~3%)이라, 남는 부족을 리모델링·업종 전환으로 메운다면 이 재고의 몇 %가 필요한지를 규모 비교로만 보여 줍니다. 신축, 오피스 등 비숙박 건물의 용도 전환은 이 표에 없습니다.';
  }
  // 야놀자리서치(2026.11) 보고서의 가정·추정값(보고서 표 2·5·6과 본문). 이 값은 보고서 인용이고, 옆 칸은 이 대시보드 자료로 잰 값
  const YJ = { cap: 46100, seoul: [20800, 27700], hotelShare: 70, rooms: 30, seoul5: 3860, rest10: 14350, motel: [[1000, 7500], [2000, 18800], [3000, 33800]],
    sell: 25, closeN: 5092, closeShare: 59.4, visit: 76.8, roomShare: 27.4, base: '2026년 정부 전망 2,300만 명 → 3,000만 명(+700만)' };
  function renderScenYJ(pts, yH, A) {
    const SY = meta.stock_years || [], yi = SY.length - 1;
    $('sc-yj-card').hidden = !pts.length || yi < 0; if (!pts.length || yi < 0) return;
    const f = v => fmt(Math.round(v)), pc1 = v => v.toFixed(1) + '%';
    // 여관·여인숙 영업 시설·객실(가장 최근 연말, 업종 선택과 무관하게 전부)
    const mo = T.map((t, i) => ['여관업', '여인숙업'].includes(t.name) ? i : -1).filter(i => i >= 0);
    let mn = 0, mr = 0; S.forEach(sd => sd.stk.forEach(rows => (rows || []).forEach(r => { if (mo.includes(r[0])) { mn += r[1 + yi]; mr += r[1 + SY.length + yi]; } })));
    const avg = mn ? mr / mn : null;
    // 2020~2025년 폐업(인허가 기록): 숙박업(공중위생관리법) 가운데 여관업 비중
    let cs = 0, cy = 0; for (const [, , t, y, , n] of close) if (y >= 2020 && y <= 2025 && T[t] && T[t].cat === '숙박업') { cs += n; if (T[t].name === '여관업') cy += n; }
    const seoul = pts.find(p => p.sd === '서울'), rest = pts.filter(p => p.sd !== '서울'), restRooms = rest.reduce((a, p) => a + p.reg, 0);
    const restRoom80 = rest.reduce((a, p) => a + Math.max(0, p.room80), 0), short = pts.filter(p => p.gap > 0);
    const reg = sd => { const r = hoRows.find(x => x.year === yH && x.sido === sd && x.sgg === '' && x.grade === '등록'); return r ? r.rooms : null; };
    const yI = ivs ? Object.keys(ivs.visit).sort().at(-1) : null;
    // 외국인 숙박일 중 호텔 비중 = 호텔 이용 비중×호텔 숙박 기간 ÷ Σ(유형 이용 비중×유형 숙박 기간), 외래관광객조사 전국
    const hs = ivs && ivs.lodge_nights ? Object.keys(ivs.lodge_nights).sort().map(y => { const sh = ivs.lodge[y], nt = ivs.lodge_nights[y]; if (!sh || !nt || !sh['호텔'] || !nt['호텔']) return null;
      const ks = Object.keys(sh).filter(k => nt[k] != null), tot = ks.reduce((a, k) => a + sh[k] * nt[k], 0), nights = tot / ks.reduce((a, k) => a + sh[k], 0);
      return { y, share: sh['호텔'] * nt['호텔'] / tot * 100, nights, use: sh['호텔'], hn: nt['호텔'] }; }).filter(Boolean) : [];
    const hsN = hs.at(-1);
    const rows = [
      ['3천만 명 때 필요한 호텔 수용력', `전국 약 ${f(YJ.cap)}실 (추가 수요 환산, 순부족 아님)`, `부족한 시도의 순부족 합 ${f(short.reduce((a, p) => a + p.gap, 0))}실 (${short.map(p => p.sd).join('·') || '없음'})`, `보고서: ${YJ.base}, 객실 그대로 두고 추가 수요만. 대시보드: ${yH}년 ${fmt(Math.round(A / 1e4))}만 명 → 3,000만 명, 지금 객실의 80% 여유를 먼저 쓰고 남는 부족`],
      ['서울 몫', `약 ${f(YJ.seoul[0])}~${f(YJ.seoul[1])}실 (전국의 45~60% 가정)`, seoul ? `${f(seoul.gap)}실 (순부족)` : '·', '같은 방향. 기준 연도·정의가 달라 크기 비교는 참고만'],
      ['외국인 숙박일 중 호텔 비중', `${YJ.hotelShare}% (기준 시나리오 가정)`, hsN ? `${pc1(hsN.share)} (${hsN.y}년 실측)` : '숙박시설별 숙박 기간 자료 수집 대기', hsN ? `실측을 넣으면 보고서 기준 시나리오의 약 ${Math.round(hsN.share / YJ.hotelShare * 100)}%(약 ${f(YJ.cap * hsN.share / YJ.hotelShare)}실)로 줄어듦` : '실측이 낮으면 필요 호텔 수용력도 그만큼 작아짐'],
      ['서울 기존 호텔 여유', `이용률 +5%p → 약 ${f(YJ.seoul5)}실`, seoul ? `이용률 ${pc1(seoul.occ)} → 80%까지 ${f(seoul.room80)}실` : '·', '보고서의 +5%p는 이용률 약 84%로 보고서의 80% 기준을 넘음'],
      ['서울 외 기존 호텔 여유', `이용률 +10%p → 약 ${f(YJ.rest10)}실`, `시도별 80%까지 남은 객실 합 ${f(restRoom80)}실 (등록 ${f(restRooms)}실)`, '여유는 보고서 가정보다 크지만 외국인 방문이 적은 시도에 많음(위 시도 표)'],
      ['모텔 곳당 객실', `${YJ.rooms}실 (가정)`, avg ? `${avg.toFixed(1)}실 (여관·여인숙 ${f(mn)}곳 ${f(mr)}실, ${SY[yi]}년 말)` : '·', '인허가 객실 기재값(빈 칸은 업종 중앙값)'],
      ...YJ.motel.map(([n, c]) => [`모텔 ${f(n)}곳 전환 효과`, `약 ${f(c)}실`, avg ? `약 ${f(n * avg * YJ.sell / 100 / 0.8)}실` : '·', `같은 산식(객실 × 외국인 추가 판매 ${YJ.sell}% ÷ 80%)에 실제 곳당 객실만 바꿈`]),
      ['2020~2025년 폐업 중 여관업', `${f(YJ.closeN)}곳 중 ${pc1(YJ.closeShare)}`, cs ? `${f(cs)}곳 중 ${f(cy)}곳, ${pc1(cy / cs * 100)}` : '·', '둘 다 행정안전부 인허가, 숙박업(공중위생관리법) 기준. 집계 시점만 다름'],
      ['서울: 외국인 방문율 vs 객실 비중', `${YJ.visit}% vs ${YJ.roomShare}% (관광숙박업 = 호텔업 + 휴양콘도)`, yI && reg('서울') ? `${ivs.visit[yI]['서울']}% vs ${pc1(reg('서울') / reg('전국') * 100)} (호텔업만, ${yH}년)` : '·', '콘도를 빼면 서울 비중이 커짐. 분모가 달라 순서만 비교'],
    ];
    const head = ['항목', '보고서 (가정·추정)', '이 대시보드 (실측)', '메모'];
    $('sc-yj').innerHTML = `<thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>` + rows.map(r => `<tr>${r.map((c, i) => `<td${i === 2 ? ' style="font-weight:700"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody>';
    csvSet('sc-yj', head, rows);
    $('sc-yj-hotel').innerHTML = hs.length ? '<thead><tr><th>연도</th><th>호텔 이용 비중</th><th>호텔 숙박 기간</th><th>숙박시설 이용자 평균 숙박</th><th>숙박일 중 호텔 비중</th></tr></thead><tbody>'
      + hs.map(h => `<tr><td>${h.y}</td><td>${pc1(h.use)}</td><td>${h.hn}박</td><td>${h.nights.toFixed(1)}박</td><td style="font-weight:700">${pc1(h.share)}</td></tr>`).join('') + '</tbody>'
      : '<tbody><tr><td>외래관광객조사 숙박시설별 숙박 기간이 아직 들어오지 않았습니다(다음 정기 수집 때 들어옴).</td></tr></tbody>';
    $('sc-yj-note').textContent = '숙박일 중 호텔 비중 = 주요 이용 숙박시설이 호텔인 응답 비중 × 호텔 숙박 기간 ÷ Σ(유형별 응답 비중 × 유형별 숙박 기간), 외래관광객조사 전국 전체 응답, 60박 이상 제외. 주요 이용 숙박시설(하나만 고르는 문항) 기준이라 여러 유형에 나눠 묵은 경우는 반영되지 않습니다. '
      + '보고서 값은 원문 그대로 옮겼고(표 2·5·6과 본문), 보고서가 쓴 민간 자료(야놀자 분기 동향, CBRE, 쿠시먼)는 이 대시보드에 없습니다.';
  }
  /* ---------- 외국인 방문객 연령대별(외래관광객조사, ivs.json "age"): 방문 지역·주요 이용 숙박시설·시도 안 숙박 기간 ---------- */
  const AGE_G = ['15~19세', '20대', '30대', '40대', '50대', '60대 이상'];
  const AGE_LODGE = [['호텔', '호텔'], ['게스트하우스호스텔', '게스트하우스·호스텔'], ['민박펜션', '민박·펜션'], ['모텔여관', '모텔·여관'], ['콘도미니엄리조트', '콘도·리조트'], ['친척또는친구집', '친척·친구 집'], ['학교회사기숙사연수원등', '기숙사·연수원'], ['기타', '기타']];
  function renderVisAge() {
    const A = ivs && ivs.age, ok = A && A.visit && Object.keys(A.visit).length;
    $('age-sec').hidden = !ok; if (!ok) return;
    const last = t => A[t] ? Object.keys(A[t]).sort().at(-1) : null, yV = last('visit'), yL = last('lodge'), yN = last('nights'), yLN = last('lodge_nights');
    const V = A.visit[yV], all = ivs.visit[yV] || {}, nOf = g => (V[g] || {}).n;
    const pc = v => v == null ? '·' : v.toFixed(1) + '%', cell = (v, hi) => `<td style="${hi ? 'font-weight:700;color:var(--closed)' : ''}">${v == null ? '·' : v}</td>`;
    const maxOf = (rows, k) => Math.max(...rows.map(r => r[k]).filter(x => x != null));
    const hasN = AGE_G.some(g => nOf(g) != null);  // 연령대별 사례수는 일부 연도만 공표
    $('age-sub').textContent = `외래관광객조사(한국문화관광연구원, KOSIS) ${yV}년${hasN ? ` · 연령대별 응답자: ${AGE_G.map(g => `${g} ${nOf(g) == null ? '·' : fmt(nOf(g))}명`).join(', ')}` : ''}`;
    // 1) 방문 지역: 전체 방문율 상위 6개 시도 + 서울 방문율 첫해→최근
    const regs = Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, 6).map(x => x[0]);
    const y0 = Object.keys(A.visit).sort()[0], V0 = A.visit[y0];
    const vr = AGE_G.map(g => ({ g, n: nOf(g), ...Object.fromEntries(regs.map(r => [r, (V[g] || {})[r] ?? null])), d: V0 && V0[g] && V0[g]['서울'] != null && V[g] && V[g]['서울'] != null ? V[g]['서울'] - V0[g]['서울'] : null }));
    $('age-visit-title').textContent = `연령대별 방문 지역 (${yV}년 방문율, 복수응답)`;
    $('age-visit').innerHTML = `<thead><tr><th>연령대</th>${hasN ? '<th>응답자</th>' : ''}${regs.map(r => `<th>${r}</th>`).join('')}<th>서울 ${y0}→${yV}</th></tr></thead><tbody>`
      + vr.map(r => `<tr><td>${r.g}</td>${hasN ? `<td>${r.n == null ? '·' : fmt(r.n)}</td>` : ''}${regs.map(k => cell(r[k] == null ? null : pc(r[k]), r[k] != null && r[k] === maxOf(vr, k))).join('')}<td>${r.d == null ? '·' : `${r.d >= 0 ? '+' : '−'}${Math.abs(r.d).toFixed(1)}%p`}</td></tr>`).join('')
      + `<tr class="sum"><td>전체</td>${hasN ? '<td>·</td>' : ''}${regs.map(k => `<td>${pc(all[k])}</td>`).join('')}<td>·</td></tr></tbody>`;
    csvSet('age-visit', ['연령대', '응답자', ...regs.map(r => r + '(%)'), `서울 ${y0}→${yV}(%p)`], vr.map(r => [r.g, r.n ?? '', ...regs.map(k => r[k] ?? ''), r.d == null ? '' : +r.d.toFixed(2)]));
    // 2) 주요 이용 숙박시설 + 숙박일 중 호텔 비중(이용 비중 × 유형별 숙박 기간)
    const L = (A.lodge || {})[yL] || {}, LN = (A.lodge_nights || {})[yLN] || {};
    const hs = g => { const sh = L[g], nt = LN[g]; if (!sh || !nt || !sh['호텔'] || !nt['호텔']) return null;
      const ks = Object.keys(sh).filter(k => k !== 'n' && nt[k] != null), tot = ks.reduce((a, k) => a + sh[k] * nt[k], 0); return tot ? sh['호텔'] * nt['호텔'] / tot * 100 : null; };
    const lr = AGE_G.map(g => ({ g, ...Object.fromEntries(AGE_LODGE.map(([k]) => [k, (L[g] || {})[k] ?? null])), hn: (LN[g] || {})['호텔'] ?? null, hs: hs(g) }));
    $('age-lodge-title').textContent = `연령대별 주요 이용 숙박시설 (${yL}년, %)${yLN ? ` · 호텔 숙박 기간·숙박일 중 호텔 비중 ${yLN}년` : ''}`;
    $('age-lodge').innerHTML = `<thead><tr><th>연령대</th>${AGE_LODGE.map(([, nm]) => `<th>${nm}</th>`).join('')}<th>호텔 숙박 기간</th><th>숙박일 중 호텔 비중</th></tr></thead><tbody>`
      + lr.map(r => `<tr><td>${r.g}</td>${AGE_LODGE.map(([k]) => cell(r[k] == null ? null : pc(r[k]), r[k] != null && r[k] === maxOf(lr, k))).join('')}<td>${r.hn == null ? '·' : r.hn + '박'}</td>${cell(r.hs == null ? null : pc(r.hs), r.hs != null && r.hs === maxOf(lr, 'hs'))}</tr>`).join('') + '</tbody>';
    csvSet('age-lodge', ['연령대', ...AGE_LODGE.map(([, nm]) => nm + '(%)'), '호텔 숙박 기간(박)', '숙박일 중 호텔 비중(%)'], lr.map(r => [r.g, ...AGE_LODGE.map(([k]) => r[k] ?? ''), r.hn ?? '', r.hs == null ? '' : +r.hs.toFixed(2)]));
    // 3) 시도 안 숙박 기간: 방문율 상위 시도
    const N = (A.nights || {})[yN] || {}, nr = AGE_G.map(g => ({ g, ...Object.fromEntries(regs.map(r => [r, (N[g] || {})[r] ?? null])) }));
    $('age-nights-title').textContent = `연령대별 시도 안 숙박 기간 (${yN}년, 박, 60박 이상 제외)`;
    $('age-nights').innerHTML = `<thead><tr><th>연령대</th>${regs.map(r => `<th>${r}</th>`).join('')}</tr></thead><tbody>`
      + nr.map(r => `<tr><td>${r.g}</td>${regs.map(k => cell(r[k], r[k] != null && r[k] === maxOf(nr, k))).join('')}</tr>`).join('')
      + `<tr class="sum"><td>전체</td>${regs.map(k => `<td>${ivs.nights[yN] && ivs.nights[yN][k] != null ? ivs.nights[yN][k] : '·'}</td>`).join('')}</tr></tbody>`;
    csvSet('age-nights', ['연령대', ...regs.map(r => r + '(박)')], nr.map(r => [r.g, ...regs.map(k => r[k] ?? '')]));
    // 한눈에 보기
    const top = (rows, k) => rows.filter(r => r[k] != null).sort((a, b) => b[k] - a[k])[0], low = (rows, k) => rows.filter(r => r[k] != null).sort((a, b) => a[k] - b[k])[0];
    const T = [], sv = top(vr, '서울'), sl = low(vr, '서울'), gh = top(lr, '게스트하우스호스텔'), ho = top(lr, '호텔'), hsT = top(lr, 'hs'), hsL = low(lr, 'hs');
    if (sv && sl) T.push(`서울 방문율은 ${sv.g}가 ${pc(sv['서울'])}로 가장 높고 ${sl.g}가 ${pc(sl['서울'])}로 가장 낮습니다.`);
    if (gh && ho) T.push(`게스트하우스·호스텔은 ${gh.g}(${pc(gh['게스트하우스호스텔'])}), 호텔은 ${ho.g}(${pc(ho['호텔'])})가 가장 많이 씁니다.`);
    if (hsT && hsL) T.push(`숙박일 기준 호텔 비중은 ${hsT.g} ${pc(hsT.hs)}에서 ${hsL.g} ${pc(hsL.hs)}까지입니다. 늘어나는 외국인이 어느 연령대냐에 따라 필요한 숙박 유형이 달라집니다.`);
    $('age-text').innerHTML = T.map(x => `<li>${esc(x)}</li>`).join('');
    $('age-note').textContent = '외래관광객조사 연령대별 응답 값입니다(전국 표본, 시군구 없음). 연령 표기가 해마다 달라(2016~2019·2021~2022년은 15~20세·21~30세…61세 이상, 2020·2023년 이후는 15~19세·20대…60대 이상) 같은 연령대로 묶었고, 그래서 연도 비교에는 경계가 1년 어긋난 효과가 섞입니다. '
      + '연령대별 응답자 수는 KOSIS가 일부 연도에만 공표하며(있으면 표본 크기, 가중 전), 15~19세처럼 표본이 작은 연령대는 값이 크게 흔들립니다. 방문율은 복수응답이라 합이 100%를 넘습니다. 주요 이용 숙박시설은 한 가지만 고르는 문항이라 여러 유형에 나눠 묵은 경우는 주된 것만 반영됩니다. '
      + '숙박일 중 호텔 비중 = 호텔 이용 비중 × 호텔 숙박 기간 ÷ Σ(유형별 이용 비중 × 유형별 숙박 기간). 붉은 굵은 숫자는 열마다 가장 큰 값입니다.';
  }
  $('sc-seoul').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || b.disabled) return; scSeoul = b.dataset.v ? +b.dataset.v : null; renderScen(); });
  /* ---------- 3T 상황판(종합 탭): 시점(숙소 증가 vs 방문 증가)·등급(호텔 등급별 이용률·요금)·지역(외국인 방문율 vs 호텔 객실 비중)과
     규칙 기반 검토 신호. 기준값은 T3에 모으고 화면 설명도 여기서 만듦. 신호는 현장 확인·정책 검토를 위한 것이지 결론이 아님 ---------- */
  const T3 = { surge: 20, surgeHi: 40, surgeMin: 1e5, gap: 10, gapHi: 25, roomMin: 300, decline: -10, dep: 30, depHi: 40 };
  const T3_LV = { HIGH: ['우선 검토', 'var(--closed)', 0], MEDIUM: ['모니터링', '#b7791f', 1], INFO: ['참고', 'var(--muted)', 2] };
  function render3T() {
    const SY = meta.stock_years, ok = visits && SY && SY.length;
    $('t3-card').hidden = !ok; if (!ok) return;
    const P = visPeriods('y'), full = y => { const j = P.keys.indexOf(String(y)); return j >= 0 && !P.partial[j] ? j : -1; };
    const y1 = SY.filter(y => full(y) >= 0).at(-1), y0 = y1 - 2;
    if (!y1 || !SY.includes(y0)) { $('t3-card').hidden = true; return; }
    const yv = (v, y, kinds = [0, 1]) => { const j = full(y); if (!v || j < 0) return null; let t = 0;
      for (const i of P.idx[j]) for (const k of kinds) { if (v[k][i] == null) return null; t += v[k][i]; } return t; };
    const useT = t => state.types.has(t), col = (y, rooms) => (rooms ? 1 + SY.length : 1) + SY.indexOf(y);
    const stock = (si, gis, y, rooms) => { let t = 0; const sis = si < 0 ? S.map((_, i) => i) : [si];
      for (const s of sis) (gis && si >= 0 ? gis : S[s].stk.map((_, gi) => gi)).forEach(gi => (S[s].stk[gi] || []).forEach(r => { if (useT(r[0])) t += r[col(y, rooms)]; }));
      return t; };
    const chg = (a, b) => a && b != null ? b / a - 1 : null, pc = v => v == null ? '·' : pct1(v), pp = v => v == null ? '·' : `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}%p`;
    const man = v => v == null ? '·' : fmt(Math.round(v / 1e4)) + '만';
    // ---- 검토 신호(전국 전부 계산, 화면은 고른 지역만) ----
    const alerts = [], sggName = (si, gi) => `${S[si].name} ${S[si].sgg[gi]}`;
    const mi = visits.m.map((_, i) => i).filter(i => visits.mfull[i]).slice(-3), ok3 = mi.length === 3 && mi[0] >= 12;
    const m3 = arr => { if (!arr || !ok3) return null; const a = mi.map(i => arr[i]), b = mi.map(i => arr[i - 12]);
      return a.concat(b).some(x => x == null) ? null : [a.reduce((p, q) => p + q, 0), b.reduce((p, q) => p + q, 0)]; };
    const ymLab = k => `${k.slice(0, 4)}.${k.slice(4)}`, m3lab = ok3 ? `${ymLab(visits.m[mi[0]])}~${ymLab(visits.m[mi[2]])}` : '';
    S.forEach((sd, si) => {
      const surge = (arr, si, gi) => { const x = m3(arr); if (!x || x[1] < T3.surgeMin) return; const g = x[0] / x[1] - 1;
        if (g * 100 >= T3.surge) alerts.push({ lv: g * 100 >= T3.surgeHi ? 'HIGH' : 'MEDIUM', si, gi, kind: '관광객 급증', mag: g,
          what: `외지인 방문자 ${m3lab} ${pc(g)} (전년 같은 달 ${man(x[1])} → ${man(x[0])})`, act: '혼잡·수용 대응 검토, 행사·계절 요인 확인' }); };
      if ((HO_SIDO[sd.name] || []).length < 2) surge(visits.msido[si], si, -1);  // 통합 시도는 광역 월별 값이 통합 전후로 이어지지 않아 시군구 신호만
      sd.sgg.forEach((_, gi) => {
        surge(visits.msgg[si] && visits.msgg[si][gi], si, gi);
        const v = visits.sgg[si] && visits.sgg[si][gi], r0 = stock(si, [gi], y0, true), r1 = stock(si, [gi], y1, true);
        const gd = chg(yv(v, y0), yv(v, y1)), gs = chg(r0, r1);
        if (gd != null && gs != null && r0 >= T3.roomMin && (gs - gd) * 100 >= T3.gap)
          alerts.push({ lv: (gs - gd) * 100 >= T3.gapHi ? 'HIGH' : 'MEDIUM', si, gi, kind: '공급 과잉 가능성', mag: gs - gd,
            what: `객실 ${pc(gs)} vs 방문자 ${pc(gd)} (${y0}→${y1}년, 차이 ${pp(gs - gd)})`, act: '신규 인허가 추이·이용률 확인, 공급 지원 재검토' });
        const n0 = stock(si, [gi], y0, false), n1 = stock(si, [gi], y1, false);
        if (gd != null && gd * 100 <= T3.decline && n1 < n0)
          alerts.push({ lv: 'INFO', si, gi, kind: '지역 관광 쇠퇴', mag: -gd,
            what: `방문자 ${pc(gd)}, 숙소 ${fmt(n0)} → ${fmt(n1)}곳 (${y0}→${y1}년)`, act: '수요 창출 우선, 유휴 숙박시설 전환·정리 검토' });
      });
    });
    for (const p of tyLast || []) if (p.ty === 'b') { const rg = tyRegion(p.sd);
      alerts.push({ lv: 'HIGH', si: rg ? rg.si : -1, gi: -1, old: p.sd, kind: '공급 부족(병목형)', mag: p.occ,
        what: `${p.sd} 호텔 이용률 ${p.occ.toFixed(1)}%, 평균 요금 ${pc(p.dAdr)} (전국보다 빠름)`, act: '용도 전환·중저가 객실 공급, 대체 숙박 활용 검토' }); }
    if (arrivals && arrivals.top && arrivals.top.length) {
      const n = arrivals.total.length, tot = arrivals.total.slice(-12).reduce((p, q) => p + q, 0), top = arrivals.top[0], sh = top.n.slice(-12).reduce((p, q) => p + q, 0) / tot;
      if (sh * 100 >= T3.dep) alerts.push({ lv: sh * 100 >= T3.depHi ? 'HIGH' : 'MEDIUM', si: -1, gi: -1, nat: true, kind: '시장 의존', mag: sh,
        what: `최근 12개월 방한 외래관광객의 ${(sh * 100).toFixed(1)}%가 ${top.name} (${ymLab(arrivals.months[n - 12])}~${ymLab(arrivals.months[n - 1])})`, act: '국적 다변화 마케팅, 특정 시장 충격 대비' }); }
    // ---- 고른 지역 ----
    const cur = U ? { si: -1, gi: -1 } : curReg(), si = cur.si, gis = si >= 0 ? gisOf(cur) : null;
    const hoOld = si < 0 ? '전국' : (() => { const xs = HO_SIDO[S[si].name] || []; if (xs.length < 2) return xs[0];
      const nm = gis && gis.length ? S[si].sgg[gis[0]] : null; return nm && TY_GJ.has(nm) ? '광주' : xs.at(-1); })();
    const mine = alerts.filter(a => si < 0 ? true : a.nat ? false : a.si === si && (a.gi < 0 ? (!a.old || a.old === hoOld || (HO_SIDO[S[si].name] || []).length < 2) : !gis || gis.includes(a.gi)))
      .sort((a, b) => T3_LV[a.lv][2] - T3_LV[b.lv][2] || b.mag - a.mag);
    const v = visOf(cur), v1 = yv(v, y1), vp = yv(v, y1 - 1), f1 = yv(v, y1, [1]), fp = yv(v, y1 - 1, [1]);
    const r0 = stock(si, gis, y0, true), r1 = stock(si, gis, y1, true), gs = chg(r0, r1), gd = chg(yv(v, y0), v1), gap = gs != null && gd != null ? gs - gd : null;
    const ho = (g, y) => hoRows && hoRows.find(r => r.year === y && r.sido === hoOld && r.sgg === '' && r.grade === g);
    const yH = hoRows ? [...new Set(hoRows.map(r => r.year))].sort() : [], hN = yH.at(-1), h0 = yH[0], hAll = hN && ho('전체', hN);
    const grades = hN ? HO_GRADES.map(g => [g, ho(g, h0), ho(g, hN)]).filter(([, a, b]) => b && b.n >= HO_MIN && b.occ != null) : [];
    const topOcc = grades.slice().sort((a, b) => b[2].occ - a[2].occ)[0];
    const adrUp = grades.filter(([, a, b]) => a && a.n >= HO_MIN && a.adr && b.adr).map(([g, a, b]) => [g, b.adr / a.adr - 1]).sort((a, b) => b[1] - a[1])[0];
    const adrAll = hAll && ho('전체', h0) ? hAll.adr / ho('전체', h0).adr - 1 : null;
    const yI = ivs ? Object.keys(ivs.visit).sort().at(-1) : null, terr = hoOld === '전국' ? '서울' : hoOld;
    const vis = yI ? ivs.visit[yI][terr] : null;
    const regOf = sd => { const r = hoRows && hoRows.find(x => x.year === hN && x.sido === sd && x.sgg === '' && x.grade === '등록'); return r ? r.rooms : null; };
    const roomSh = regOf(terr) && regOf('전국') ? regOf(terr) / regOf('전국') : null;
    const sig = (val, hi, lo) => val == null ? '' : val >= hi ? ' 🔴' : val <= lo ? ' 🟢' : ' 🟡';
    const sub = si < 0 ? '전국' : regionName();
    $('t3-sub').textContent = `${sub} · 시점 ${y0}→${y1}년(선택 업종 객실, 외지인+외국인 방문자 연인원) · 등급 ${h0 || ''}→${hN || ''}년 호텔업 운영현황${hoOld && hoOld !== '전국' ? `(${hoOld})` : '(전국)'} · 지역 ${yI || ''}년 외래관광객조사`;
    const K = [
      [v1 == null ? '-' : man(v1), `방문자 연인원 ${y1}년 (전년 대비 ${pc(chg(vp, v1))})`],
      [f1 == null ? '-' : man(f1), `외국인 방문자 ${y1}년 (전년 대비 ${pc(chg(fp, f1))})`],
      [r1 ? fmt(Math.round(r1)) + '실' : '-', `영업 숙소 객실 ${y1}년 말 (${y0}년 대비 ${pc(gs)})`],
      [gap == null ? '-' : pp(gap) + sig(gap * 100, T3.gap, -T3.gap), `시점: 객실 증가율 − 방문 증가율 (${y0}→${y1}, ±${T3.gap}%p 밖이면 과잉🔴·부족🟢 쪽 신호)`],
      [hAll ? hAll.occ.toFixed(1) + '%' + sig(hAll.occ, 75, 55) : '-', `등급: 호텔 이용률 ${hN || ''}년${topOcc ? ` · 가장 찬 등급 ${topOcc[0]} ${topOcc[2].occ.toFixed(1)}%` : ''} (75% 이상🔴, 55% 미만🟢)`],
      [adrAll == null ? '-' : pc(adrAll), `등급: 평균 요금 ${h0 || ''}→${hN || ''}년${adrUp ? ` · 가장 오른 등급 ${adrUp[0]} ${pc(adrUp[1])}` : ''}`],
      [vis == null ? '-' : `${vis}% vs ${roomSh == null ? '·' : (roomSh * 100).toFixed(1) + '%'}`, `지역: ${terr} 외국인 방문율 vs 전국 등록 호텔 객실 중 ${terr} 비중 (분모가 달라 크기 말고 차이만 볼 것)`],
      [`${mine.length}건`, `검토 신호 (우선 검토 ${mine.filter(a => a.lv === 'HIGH').length}건)`],
    ];
    $('t3-kpis').innerHTML = K.map(k => `<div class="kpi"><b>${k[0]}</b><span>${esc(k[1])}</span></div>`).join('');
    // 이번에 달라진 것: 최근 완결 월 방문, 최근 365일 인허가·폐업, 신호 요약
    const lastM = visits.m.map((_, i) => i).filter(i => visits.mfull[i]).at(-1), news = [];
    // 월별 값: 시군구 고르면 그 시군구(들) 합, 광역은 광역 값, 전국·통합 시도(전남광주)는 시군구 합(광역 값이 통합 전후로 이어지지 않음).
    // 시군구 합은 시군구를 넘나든 방문자가 겹쳐 세지만 전년 같은 달과의 비교에는 일관됨
    const sggOf = s => S[s].sgg.map((_, gi) => visits.msgg[s] && visits.msgg[s][gi]).filter(Boolean);
    const merged = si >= 0 && (HO_SIDO[S[si].name] || []).length > 1, mSum = si < 0 || (merged && !gis);
    // 시군구 합은 두 달 모두 값이 있는 시군구만 더함(2026년에 새로 생긴 인천 구처럼 전년 값이 없는 곳은 뺌)
    const pair = arrs => { let a = 0, b = 0, k = 0; for (const x of arrs) if (x && x[lastM] != null && x[lastM - 12] != null) { a += x[lastM]; b += x[lastM - 12]; k++; } return k ? [a, b] : null; };
    const mPair = lastM >= 12 ? (si < 0 ? pair(S.flatMap((_, s) => sggOf(s))) : gis ? pair(gis.map(gi => visits.msgg[si] && visits.msgg[si][gi])) : merged ? pair(sggOf(si))
      : visits.msido[si] && visits.msido[si][lastM] != null && visits.msido[si][lastM - 12] != null ? [visits.msido[si][lastM], visits.msido[si][lastM - 12]] : null) : null;
    if (mPair && mPair[1]) news.push(`${ymLab(visits.m[lastM])} 외지인 방문자${mSum ? '(시군구 합)' : ''} ${man(mPair[0])}, 전년 같은 달보다 ${pc(mPair[0] / mPair[1] - 1)}`);
    let nw = 0, cl = 0; const sis = si < 0 ? S.map((_, i) => i) : [si];
    for (const s of sis) (gis && si >= 0 ? gis : S[s].sgg.map((_, gi) => gi)).forEach(gi => { const x = r12Of(s, gi); nw += x.nw; cl += x.cl; });
    news.push(`최근 365일 신규 인허가 ${fmt(nw)}곳, 폐업 ${fmt(cl)}곳 (순${nw >= cl ? '증' : '감'} ${fmt(Math.abs(nw - cl))}곳, 선택 업종)`);
    news.push(mine.length ? `검토 신호 ${mine.length}건: ${Object.entries(mine.reduce((o, a) => (o[a.kind] = (o[a.kind] || 0) + 1, o), {})).map(([k, n]) => `${k} ${n}`).join(', ')}` : '검토 신호 없음');
    $('t3-news').innerHTML = news.map(x => `<li>${esc(x)}</li>`).join('');
    const MAX = 20, shown = mine.slice(0, MAX);
    $('t3-alert-title').textContent = `검토 신호 (${sub}${mine.length > MAX ? ` · 상위 ${MAX}건, 전체 ${mine.length}건은 CSV` : ''})`;
    const where = a => a.nat ? '전국' : a.gi >= 0 ? sggName(a.si, a.gi) : a.old ? `${a.old}${S[a.si] && S[a.si].name.startsWith(a.old) ? '' : ` (${S[a.si] ? S[a.si].name : ''})`}` : S[a.si].name;
    $('t3-alerts').innerHTML = shown.length ? '<thead><tr><th>단계</th><th>신호</th><th>지역</th><th>근거</th><th>검토할 일</th></tr></thead><tbody>' + shown.map(a =>
      `<tr><td style="color:${T3_LV[a.lv][1]};font-weight:700">${T3_LV[a.lv][0]}</td><td>${esc(a.kind)}</td><td>${esc(where(a))}</td><td>${esc(a.what)}</td><td>${esc(a.act)}</td></tr>`).join('') + '</tbody>'
      : '<tbody><tr><td>이 지역에서 기준을 넘은 신호가 없습니다.</td></tr></tbody>';
    csvSet('t3-alerts', ['단계', '신호', '지역', '근거', '검토할 일'], mine.map(a => [T3_LV[a.lv][0], a.kind, where(a), a.what, a.act]));
    $('t3-note').textContent = `신호 기준(연구용): 관광객 급증 = 최근 완결 3개월(${m3lab}) 외지인 방문자가 전년 같은 달보다 ${T3.surge}% 이상(${T3.surgeHi}% 이상이면 우선 검토, 전년 3개월 ${man(T3.surgeMin)} 미만 지역 제외) · `
      + `공급 과잉 가능성 = ${y0}→${y1}년 객실 증가율이 방문자 증가율보다 ${T3.gap}%p 이상 높음(${T3.gapHi}%p 이상 우선 검토, 시작 객실 ${T3.roomMin}실 미만 제외) · 공급 부족 = 시도 유형이 병목형(수급 균형 탭) · `
      + `지역 관광 쇠퇴 = 방문자 ${Math.abs(T3.decline)}% 이상 감소하고 숙소가 순감 · 시장 의존 = 최근 12개월 방한 외래관광객 중 1위 국적 비중 ${T3.dep}% 이상(${T3.depHi}% 이상 우선 검토, 전국만). `
      + '신호는 기준을 넘었다는 사실일 뿐 원인이나 정책 결론이 아니며, 행사·계절·통계 개편 같은 요인을 현장에서 확인해야 합니다. 객실은 인허가 기록(빈 칸은 업종 중앙값), 방문자는 이동통신 기반 연인원, 호텔 지표는 응답 호텔업만입니다. '
      + '등급·지역 지표는 시도 단위 자료라 시군구를 고르면 그 시도 값을 보여 줍니다. 시점·등급·지역(3T) 틀은 야놀자리서치 「인바운드 3,000만 시대를 위한 숙박산업 전략」(2026.11)을 따랐습니다.';
  }

  $('ho-met').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; hoMet = b.dataset.v;
    document.querySelectorAll('#ho-met button').forEach(x => x.setAttribute('aria-pressed', String(x === b))); renderHotel(); });

  /* ---------- 관광 소비 수요 vs 숙소 노후 매트릭스: 시군구별 방문량 대비 소비액 지수(데이터랩 2203, 최근 12개월 평균)와
     인허가 20년 이상 숙소의 객실 비중(meta.sido[].rage). 기준선은 전국 시군구 중위값 ---------- */
  const MX_MIN = 100;  // 객실(추정 포함)이 이보다 적은 시군구는 비중이 불안정해 뺌
  const MX_Q = [['재생 우선', '소비 수요는 높은데 숙소가 낡음: 리모델링·재생 지원 검토', 'var(--closed)'],
    ['양호', '소비 수요가 높고 숙소도 비교적 새것', 'var(--ok)'],
    ['정비·수요 병행', '소비 수요가 낮고 숙소도 낡음: 정비와 수요 확충을 함께', '#e67e22'],
    ['수요 확충', '숙소는 비교적 새것이지만 소비 수요가 낮음: 체류·소비 콘텐츠 보강', '#2a78d6']];
  function renderMatrix() {
    const sec = $('mx-sec'), j = kix ? kix.ix.findIndex(x => x[0] === '2203') : -1;
    const ok = j >= 0 && S.some(sd => sd.rage);
    sec.hidden = !ok; if (!ok) return;
    const all = S.flatMap((sd, si) => sd.sgg.map((g, gi) => {
      const rg = (sd.rage || [])[gi], x = kixAvg({ si, gi }, '2203');
      return rg && rg[0] >= MX_MIN && x != null ? { si, gi, name: g, x, y: rg[1] / rg[0], y30: rg[2] / rg[0], rooms: rg[0], old: rg[1] } : null;
    })).filter(Boolean);
    if (all.length < 10) { sec.hidden = true; return; }
    const med = xs => { const v = [...xs].sort((a, b) => a - b), m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
    const mx = med(all.map(p => p.x)), my = med(all.map(p => p.y));
    const quad = p => p.x >= mx ? (p.y >= my ? 0 : 1) : (p.y >= my ? 2 : 3);
    all.forEach(p => { p.q = quad(p); });
    const cur = U ? null : curReg(), isSel = p => cur && cur.si === p.si && (cur.gi < 0 ? false : cur.gi === p.gi || (gisOf(cur) || []).includes(p.gi));
    const inSido = p => cur && cur.si >= 0 && cur.si === p.si;
    $('mx-sub').textContent = `전국 시군구 ${all.length}곳(객실 ${MX_MIN}실 이상) · 가로: 방문량 대비 소비액 지수(데이터랩, 최근 12개월 평균) · 세로: 인허가 20년 이상 숙소의 객실 비중 · 기준선: 전국 시군구 중위값`;
    const me = all.find(isSel), cnt = MX_Q.map((_, k) => all.filter(p => p.q === k).length);
    $('mx-kpis').innerHTML = (me ? [[MX_Q[me.q][0], `${me.name}: ${MX_Q[me.q][1]}`], [me.x.toFixed(1), `방문량 대비 소비액 지수 (전국 중위 ${mx.toFixed(1)})`], [Math.round(me.y * 100) + '%', `20년 이상 숙소 객실 비중 (전국 중위 ${Math.round(my * 100)}%)`]] : [])
      .concat([[`${fmt(cnt[0])}곳`, `전국 '재생 우선' 시군구${cur && cur.si >= 0 ? ` (${short(S[cur.si].name)} ${fmt(all.filter(p => inSido(p) && p.q === 0).length)}곳)` : ''}`]])
      .map(k => `<div class="kpi"><b>${esc(k[0])}</b><span>${esc(k[1])}</span></div>`).join('');
    const q = (xs, f) => { const v = [...xs].sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.max(0, Math.round(f * (v.length - 1))))]; };
    const xa = q(all.map(p => p.x), .01) * .95, xb = q(all.map(p => p.x), .99) * 1.05, ya = 0, yb = Math.min(1, q(all.map(p => p.y), .99) * 1.08);
    const W = 900, H = 460, L = 56, R = 16, Tp = 30, B = 40, iw = W - L - R, ih = H - Tp - B;
    const X = v => L + (Math.min(xb, Math.max(xa, v)) - xa) / (xb - xa) * iw, Y = v => Tp + ih - (Math.min(yb, Math.max(ya, v)) - ya) / (yb - ya) * ih;
    let g = '';
    // 4분면 바탕과 이름
    const qx = X(mx), qy = Y(my), rect = (x0, y0, x1, y1, k) => `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="${MX_Q[k][2]}" opacity=".06"/>`;
    g += rect(qx, Tp, W - R, qy, 0) + rect(qx, qy, W - R, Tp + ih, 1) + rect(L, Tp, qx, qy, 2) + rect(L, qy, qx, Tp + ih, 3);
    const lab = (x, y, k, a) => `<text x="${x}" y="${y}" text-anchor="${a}" style="font-size:12.5px;font-weight:700;fill:${MX_Q[k][2]}">${MX_Q[k][0]} (${fmt(cnt[k])})</text>`;
    g += lab(W - R - 6, Tp + 16, 0, 'end') + lab(W - R - 6, Tp + ih - 8, 1, 'end') + lab(L + 6, Tp + 16, 2, 'start') + lab(L + 6, Tp + ih - 8, 3, 'start');
    for (let v = 0; v <= yb + 1e-9; v += .1) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${Math.round(v * 100)}%</text>`;
    const tx = [5, 10, 20, 25, 50].find(t => (xb - xa) / t <= 8) || 50;
    for (let v = Math.ceil(xa / tx) * tx; v <= xb; v += tx) g += `<text x="${X(v)}" y="${H - 22}" text-anchor="middle">${v}</text>`;
    g += `<line x1="${qx}" x2="${qx}" y1="${Tp}" y2="${Tp + ih}" stroke="var(--muted)" stroke-dasharray="4 4"/><line x1="${L}" x2="${W - R}" y1="${qy}" y2="${qy}" stroke="var(--muted)" stroke-dasharray="4 4"/>`;
    g += `<text x="${L + iw / 2}" y="${H - 4}" text-anchor="middle">방문량 대비 소비액 지수 →</text><text x="${L - 40}" y="12" text-anchor="start">↑ 20년 이상 숙소의 객실 비중</text>`;
    const dot = (p, i, sel) => `<circle data-i="${i}" cx="${X(p.x)}" cy="${Y(p.y)}" r="${sel ? 6.5 : inSido(p) ? 5 : 3.5}" fill="${sel ? 'var(--fg)' : MX_Q[p.q][2]}" stroke="${sel || inSido(p) ? '#fff' : 'none'}" stroke-width="1.5" opacity="${sel || inSido(p) || !cur || cur.si < 0 ? .85 : .25}"/>`;
    all.forEach((p, i) => { if (!isSel(p) && !inSido(p)) g += dot(p, i, false); });
    all.forEach((p, i) => { if (inSido(p) && !isSel(p)) g += dot(p, i, false); });
    all.forEach((p, i) => { if (isSel(p)) g += dot(p, i, true) + `<text x="${X(p.x) + 9}" y="${Y(p.y) + 4}" style="font-size:12px;font-weight:700;fill:var(--fg)">${esc(p.name)}</text>`; });
    $('mx-chart').innerHTML = g;
    const svg = $('mx-chart'), tip = $('mx-tip'), wrap = svg.parentElement;
    svg.onmousemove = e => { const c = e.target.closest('circle[data-i]'); if (!c) { tip.hidden = true; return; } const p = all[+c.dataset.i];
      tip.innerHTML = `<b>${esc(regLabel(p))}</b> · ${MX_Q[p.q][0]}<br>방문량 대비 소비액 지수 ${p.x.toFixed(1)}<br>20년 이상 객실 ${Math.round(p.y * 100)}% (30년 이상 ${Math.round(p.y30 * 100)}%)<br>객실 ${fmt(p.rooms)}실`; tip.hidden = false;
      const b = wrap.getBoundingClientRect(); tip.style.left = Math.min(e.clientX - b.left + 14, b.width - tip.offsetWidth - 4) + wrap.scrollLeft + 'px'; tip.style.top = Math.max(0, Math.min(e.clientY - b.top + 10, b.height - tip.offsetHeight - 4)) + 'px'; };
    svg.onmouseleave = () => { tip.hidden = true; };
    svg.onclick = async e => { const c = e.target.closest('circle[data-i]'); if (!c) return; const p = all[+c.dataset.i]; if (state.sido !== p.si) await setSido(p.si); setSgg(p.gi); };
    // 표: 고른 광역(없으면 전국)의 시군구, 재생 우선 → 정비·수요 병행 → 수요 확충 → 양호, 같은 칸 안에서는 노후 비중 큰 순
    const order = [0, 2, 3, 1], rows = all.filter(p => !cur || cur.si < 0 || p.si === cur.si).sort((a, b) => order.indexOf(a.q) - order.indexOf(b.q) || b.y - a.y);
    $('mx-title').textContent = `${cur && cur.si >= 0 ? S[cur.si].name : '전국'} 시군구`;
    $('mx-table').innerHTML = '<thead><tr><th style="text-align:left">지역</th><th style="text-align:left">유형</th><th>방문량 대비 소비액 지수</th><th>20년 이상 객실 비중</th><th>30년 이상</th><th>객실</th></tr></thead><tbody>'
      + rows.map(p => `<tr${isSel(p) ? ' class="sum"' : ''}><td style="text-align:left">${esc(regLabel(p))}</td><td style="text-align:left;color:${MX_Q[p.q][2]};font-weight:700">${MX_Q[p.q][0]}</td><td>${p.x.toFixed(1)}</td><td>${Math.round(p.y * 100)}%</td><td>${Math.round(p.y30 * 100)}%</td><td>${fmt(p.rooms)}</td></tr>`).join('') + '</tbody>';
    csvSet('mx-table', ['지역', '유형', '방문량 대비 소비액 지수(최근 12개월 평균)', '20년 이상 객실 비중(%)', '30년 이상 객실 비중(%)', '객실(추정 포함)', '20년 이상 객실', '기준선: 소비 지수 중위', '기준선: 노후 비중 중위(%)'],
      rows.map(p => [regLabel(p), MX_Q[p.q][0], +p.x.toFixed(2), +(p.y * 100).toFixed(1), +(p.y30 * 100).toFixed(1), p.rooms, p.old, +mx.toFixed(2), +(my * 100).toFixed(1)]));
  }
  $('sd-kind').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { sdKind = b.dataset.v; renderSD(); } });
  $('sd-unit').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !b.disabled) { sdUnit = b.dataset.v; renderSD(); } });

  /* ---------- 올해 vs 작년 같은 기간(1월 1일~기준일): 광역 이하는 시설 목록에서, 전국은 meta.brief에서 ---------- */
  function ytdCounts() {  // → { y, md, nw: [[올해, 작년] per 업종], cl: [...] }
    const b = meta.brief && meta.brief.ytd; if (!b) return null;
    if (!D) return { y: b.y, md: b.md, nw: b.new, cl: b.closed };
    const nw = T.map(() => [0, 0]), cl = T.map(() => [0, 0]), y = String(b.y), py = String(b.y - 1);
    const add = (a, d, t) => { if (d && d.slice(5) <= b.md) { if (d.startsWith(y)) a[t][0]++; else if (d.startsWith(py)) a[t][1]++; } };
    for (const r of D.rows) { if (!inDetail(r)) continue; add(nw, r[11], r[2]); if (r[6] === 2) add(cl, r[12], r[2]); }
    return { y: b.y, md: b.md, nw, cl };
  }
  const ytdChg = (a, b) => b ? `${a >= b ? '+' : '−'}${Math.abs((a / b - 1) * 100).toFixed(0)}%` : '-';
  function renderYTD() {
    const c = ytdCounts(); $('ytd-sec').hidden = !c; if (!c) return;
    const per = CATS.map(() => [0, 0, 0, 0]);  // 대분류별 [신규 올해, 신규 작년, 폐업 올해, 폐업 작년]
    T.forEach((_, i) => { if (!state.types.has(i)) return; const g = per[catOf[i]]; g[0] += c.nw[i][0]; g[1] += c.nw[i][1]; g[2] += c.cl[i][0]; g[3] += c.cl[i][1]; });
    const tot = per.reduce((s, g) => s.map((v, k) => v + g[k]), [0, 0, 0, 0]);
    const rows = CATS.map((n, i) => [n, ...per[i]]).filter(r => r[1] + r[2] + r[3] + r[4]).concat([['합계', ...tot]]);
    const col = (a, b, up) => !b ? '' : (a > b) === up ? 'var(--ok)' : a === b ? '' : 'var(--closed)';
    const md = c.md.replace('-', '.');
    $('ytd-sub').textContent = `${regionName()} · ${c.y}.01.01~${c.y}.${md} vs ${c.y - 1}.01.01~${c.y - 1}.${md}${state.types.size < T.length ? ' · 선택 업종' : ''}`;
    $('ytd-table').innerHTML = `<thead><tr><th>업종</th><th>신규 ${c.y - 1}</th><th>신규 ${c.y}</th><th>증감</th><th>폐업 ${c.y - 1}</th><th>폐업 ${c.y}</th><th>증감</th><th>${c.y} 순증</th></tr></thead><tbody>`
      + rows.map(([n, a, b, x, z], k) => `<tr${k === rows.length - 1 ? ' class="sum"' : ''}><td>${esc(n)}</td><td>${fmt(b)}</td><td>${fmt(a)}</td><td style="color:${col(a, b, true)}">${ytdChg(a, b)}</td><td>${fmt(z)}</td><td>${fmt(x)}</td><td style="color:${col(x, z, false)}">${ytdChg(x, z)}</td><td>${a - x >= 0 ? '+' : '−'}${fmt(Math.abs(a - x))}</td></tr>`).join('') + '</tbody>';
    csvSet('ytd-table', ['업종', `신규 ${c.y - 1}`, `신규 ${c.y}`, `폐업 ${c.y - 1}`, `폐업 ${c.y}`], rows.map(([n, a, b, x, z]) => [n, b, a, z, x]));
  }

  /* ---------- 최근 인허가·폐업: 광역을 고르면 시설 목록(pts/<si>.json)에서 기간 안의 신규 인허가·폐업을 날짜순으로 ---------- */
  let recentDays = 30, recentKind = 'all';
  function renderRecent() {
    document.querySelectorAll('#recent-per button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.v === recentDays)));
    document.querySelectorAll('#recent-kind button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === recentKind)));
    if (!D) { $('recent-table').innerHTML = ''; $('recent-sub').textContent = '광역이나 기초를 고르면 그 지역의 최근 신규 인허가·폐업 시설 목록이 나옵니다.'; csvSet('recent-table', [], []); return; }
    const end = meta.updated.slice(0, 10), d0 = new Date(end); d0.setDate(d0.getDate() - recentDays);
    const from = d0.toISOString().slice(0, 10), ev = [];
    for (const r of D.rows) {
      if (!inDetail(r) || !state.types.has(r[2])) continue;
      if (recentKind !== 'close' && r[11] >= from && r[11] <= end) ev.push(['신규', r[11], r]);
      if (recentKind !== 'new' && r[6] === 2 && r[12] >= from && r[12] <= end) ev.push(['폐업', r[12], r]);
    }
    ev.sort((a, b) => b[1].localeCompare(a[1]));
    const place = r => U ? U.names[r[3]] : `${S[state.sido].sgg[r[3]]}${D.dongs[r[3]] && D.dongs[r[3]][r[4]] ? ' ' + D.dongs[r[3]][r[4]] : ''}`;
    const nNew = ev.filter(e => e[0] === '신규').length, nCl = ev.length - nNew, SHOW = 300;
    $('recent-sub').textContent = `${regionName()} · ${from.replace(/-/g, '.')}~${end.replace(/-/g, '.')} · 선택 업종 신규 ${fmt(nNew)}곳, 폐업 ${fmt(nCl)}곳`;
    $('recent-table').innerHTML = `<thead><tr><th>날짜</th><th>구분</th><th>업소명</th><th>업종</th><th>지역</th><th>지금 상태</th></tr></thead><tbody>`
      + ev.slice(0, SHOW).map(([k, d, r], i) => `<tr data-k="${i}"><td>${d.replace(/-/g, '.')}</td><td style="color:${k === '폐업' ? 'var(--closed)' : 'var(--ok)'}">${k}</td><td style="text-align:left">${esc(r[9])}</td><td style="text-align:left">${esc(T[r[2]].name)}</td><td style="text-align:left">${esc(place(r))}</td><td>${ST[r[6]]}</td></tr>`).join('')
      + (ev.length > SHOW ? `<tr><td colspan="6" class="note">${fmt(ev.length - SHOW)}건 더 있습니다(CSV에는 모두 들어 있음).</td></tr>` : '')
      + (ev.length ? '' : '<tr><td colspan="6" class="note">이 기간에 해당하는 시설이 없습니다.</td></tr>') + '</tbody>';
    $('recent-table').onclick = e => {
      const tr = e.target.closest('tr[data-k]'); if (!tr || !mapReady) return;
      const r = ev[+tr.dataset.k][2]; if (r[0] == null) return;
      document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
      map.flyTo({ center: [r[1], r[0]], zoom: 16, duration: 900 });
      new maplibregl.Popup({ maxWidth: '260px' }).setLngLat([r[1], r[0]]).setHTML(`<b>${esc(r[9])}</b><br>${esc(T[r[2]].name)} · ${ST[r[6]]}<br>${esc(r[10])}<br><small>인허가 ${esc(r[11])}${r[12] ? ' · 폐업 ' + esc(r[12]) : ''}${r[13] ? ' · 위치는 동 단위 근사' : ''}</small>`).addTo(map);
    };
    csvSet('recent-table', ['날짜', '구분', '업소명', '업종', '지역', '주소', '지금 상태', '인허가일', '폐업일'], ev.map(([k, d, r]) => [d, k, r[9], T[r[2]].name, place(r), r[10], ST[r[6]], r[11], r[12]]));
  }
  $('recent-per').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { recentDays = +b.dataset.v; renderRecent(); } });
  $('recent-kind').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { recentKind = b.dataset.v; renderRecent(); } });

  /* ---------- 업종별 생존 곡선: 카플란-마이어, 인허가 후 n년 뒤에도 영업(휴업 포함) 중일 확률 (build.py → survival.json) ---------- */
  let surv = null;
  function renderSurv() {
    $('surv-sec').hidden = !surv;
    if (!surv) return;
    const r = U ? null : curReg(), key = !r || r.si < 0 ? 'nat' : r.grp != null || r.gi < 0 ? String(r.si) : `${r.si}:${r.gi}`;
    const v = surv.v[key], n = surv.n[key];
    const name = key === 'nat' ? '전국' : regLabel(key.includes(':') ? { si: r.si, gi: r.gi } : { si: r.si, gi: -1 });
    if (!v) { $('surv').innerHTML = ''; $('surv-table').innerHTML = ''; $('surv-sub').textContent = `${name}: 자료가 부족합니다.`; return; }
    const groups = [['전체', 'var(--fg)', 0], ...surv.cats.map((c, i) => [c, `var(--c${i})`, i + 1])].filter(([, , g]) => n[g] >= 100 && v[g] && v[g].some(x => x != null));
    $('surv-legend').innerHTML = groups.map(([nm, col]) => `<span><i style="background:${col}"></i>${esc(nm)}</span>`).join('');
    lineChart($('surv'), $('surv-tip'), surv.t.map(t => t + '년'), groups.map(([nm, col, g]) => ({ name: nm, color: col, vals: v[g] })),
      { partial: surv.t.map(() => false), div: 1, unit: x => x + '%', tip: x => x.toFixed(1) + '%' });
    $('surv-sub').textContent = `${name}${U ? ' (합쳐 보기 중에는 전국)' : r && r.grp != null ? ' (묶음은 광역 기준)' : !U && state.dong >= 0 ? ' (읍·면·동은 시군구 기준)' : ''} · ${surv.from}년 이후 인허가 ${fmt(n[0])}곳`;
    const at = [1, 3, 5, 10];
    $('surv-table').innerHTML = `<thead><tr><th>업종</th><th>대상</th>${at.map(t => `<th>${t}년</th>`).join('')}</tr></thead><tbody>`
      + groups.map(([nm, col, g]) => `<tr><td style="text-align:left"><span class="sw" style="background:${col}"></span>${esc(nm)}</td><td>${fmt(n[g])}</td>${at.map(t => `<td>${v[g][t - 1] == null ? '-' : v[g][t - 1].toFixed(1) + '%'}</td>`).join('')}</tr>`).join('') + '</tbody>';
    csvSet('surv-table', ['지역', '업종', '대상', ...surv.t.map(t => `${t}년 생존율(%)`)], groups.map(([nm, , g]) => [name, nm, n[g], ...v[g].map(x => x ?? '')]));
    $('surv-note').textContent = `인허가 후 n년 뒤에도 문을 열고 있을(휴업 포함) 확률을 카플란-마이어 방식으로 추정했습니다. ${surv.from}년 이후 인허가만 쓰고, 아직 영업 중인 시설은 지금까지만 관찰된 것으로 처리합니다. 폐업일이 없는 폐업은 뺐습니다. 업종은 대분류이며 위의 업종 선택과 관계없이 계산합니다. 남은 시설이 20곳 미만인 해는 그리지 않고, 대상이 100곳 미만인 업종은 뺐습니다. '지역 진단'의 3년 생존율은 특정 해 인허가만 따로 본 값이라 이 곡선과 조금 다릅니다.`;
  }
  getJSON('data/survival.json', null).then(d => { surv = d; renderSurv(); });

  /* ---------- 데이터 기준일 (build.py → meta.fresh) ---------- */
  $('fresh-table').innerHTML = '<thead><tr><th>자료</th><th>최신 기준</th><th>갱신</th></tr></thead><tbody>'
    + (meta.fresh || []).map(([n, d, c]) => `<tr><td>${esc(n)}</td><td><b>${esc(d)}</b></td><td>${esc(c)}</td></tr>`).join('') + '</tbody>';
  $('fresh').hidden = !(meta.fresh || []).length;

  /* ---------- 대중교통: 역세권 숙소 (지하철·도시철도역 반경 안 영업 숙소, build.py → stations.json) ---------- */
  let STN = null, stnSel = -1;
  const kmLabel = km => km < 1 ? km * 1000 + 'm' : km + 'km';
  /* ---------- 업종별 객실·노후도: 반경 카드(역·터미널·관광지·축제)와 지역 카드(종합). 시설 목록(pts/<si>.json)의 영업 숙소를 직접 셈.
     반경 카드는 위 '업종별 숙소 수' 표와 같이 좌표가 정확한 숙소만, 지역 카드는 주소로 지역이 정해진 모든 영업 숙소.
     카드 틀은 index.html의 [data-agecard] 자리에 만들어 넣음 ---------- */
  const AGE_BANDS = [[0, 10, '10년 미만', '#a1d99b'], [10, 20, '10~19년', '#fdd49e'], [20, 30, '20~29년', '#fc8d59'], [30, 1e9, '30년 이상', '#d7301f']];
  const ageCards = {};  // 카드 id → { km: 고른 반경(또는 지역 카드의 보기), tok, redo: 버튼을 눌렀을 때 다시 그리기 }
  // 안 보이는 탭의 반경 카드·축제 진단은 시도별 숙소 점·관광지 자료(수 MB)를 받으므로 그 탭을 열 때 그림(setTab이 실행)
  const deferred = new Map();
  const deferIfHidden = (id, fn) => { if (!$(id).closest('.tab-off')) { deferred.delete(id); return false; } deferred.set(id, fn); return true; };
  document.querySelectorAll('[data-agecard]').forEach(el => {
    const p = el.dataset.agecard, reg = el.dataset.kind === 'region';
    el.innerHTML = `<button class="btn csv" data-csv="${p}-age" data-name="${esc(el.dataset.name)}">CSV</button><h3 style="margin-bottom:10px" id="${p}-age-title">업종별 객실과 노후도</h3>
      <div class="seg" id="${p}-age-r" role="group" aria-label="${reg ? '보기' : '반경'}" style="margin-bottom:12px"></div>
      <div class="kpis" id="${p}-age-kpis"></div>
      <p class="roomest" id="${p}-age-est" hidden></p>
      <div class="legend" id="${p}-age-legend" style="margin-top:12px"></div>
      <div class="tablewrap"${reg ? ' style="max-height:560px;overflow:auto"' : ''}><table id="${p}-age"></table></div>
      <p class="note">객실: 인허가에 신고된 객실 수입니다. 신고값이 비어 있는 숙소는 같은 업종의 중앙값으로 추정해 더했고(객실 숫자의 * 표시), 업종 상위 0.1%를 넘는 신고값은 그 값으로 잘랐습니다. 관광펜션업·야영장업은 원자료에 객실 칸이 없어 —로 표시하고 객실 합계에서도 뺍니다. 업력은 인허가 날짜부터 지난 햇수로, 건물이 지어진 해가 아닙니다(리모델링·영업자 변경은 반영되지 않음). ${reg ? '영업 중인 숙소만 셉니다(영업 상태 필터와 무관, 업종 선택은 따름). 읍·면·동은 주소로 정했고, 주소에서 읍·면·동을 찾지 못한 숙소는 \'미상\'으로 묶습니다.' : '위 표와 같이 영업 중이고 좌표가 정확한 숙소만 셉니다.'}</p>`;
    ageCards[p] = { km: null, tok: 0, redo: null };
    $(`${p}-age-r`).addEventListener('click', e => { const b = e.target.closest('button[data-km]'); if (!b || !ageCards[p].redo) return; ageCards[p].km = b.dataset.km; ageCards[p].redo(); });
  });
  // 집계 칸: 숙소 n, 객실을 셀 수 있는 숙소 rn(관광펜션업·야영장업 제외) 중 신고 rep, 객실 rooms(신고+추정), 업력
  const ageAcc = () => ({ n: 0, rn: 0, rep: 0, rooms: 0, ageN: 0, ageSum: 0, band: [0, 0, 0, 0] });
  const roomT = t => (meta.room_rule || { med: [] }).med[t] != null;
  function ageAdd(a, x) {
    a.n++;
    if (roomT(x[2])) { a.rn++; a.rooms += evRooms(x); a.rep += x[16] > 0; }
    if (x[7] > 0) { const age = yNow - x[7]; a.ageN++; a.ageSum += age; a.band[AGE_BANDS.findIndex(b => age >= b[0] && age < b[1])]++; }
  }
  const ageSum = accs => accs.reduce((o, a) => { for (const k of ['n', 'rn', 'rep', 'rooms', 'ageN', 'ageSum']) o[k] += a[k]; a.band.forEach((v, i) => { o.band[i] += v; }); return o; }, ageAcc());
  const ageOld = a => a.ageN ? (a.band[2] + a.band[3]) / a.ageN : null, agePct = x => x == null ? '-' : Math.round(x * 100) + '%';
  // rows: [[이름 칸 HTML, 이름(CSV), 집계]], head: 첫 열 제목, title: 카드 제목, csvLead: CSV 앞쪽 열 [[제목], 값들]
  function ageDraw(p, rows, head, title, csvHead, csvLead) {
    const tot = ageSum(rows.map(r => r[2])), P = agePct;
    $(`${p}-age-title`).textContent = title;
    $(`${p}-age-kpis`).innerHTML = !tot.n ? '' : [
      [fmt(Math.round(tot.rooms)) + '실', tot.rn && tot.rep < tot.rn ? '객실 (추정 포함, 아래 설명)' : '객실 (모두 신고값)'],
      [tot.rn ? (tot.rooms / tot.rn).toFixed(1) + '실' : '-', '숙소당 평균 객실'],
      [tot.ageN ? (tot.ageSum / tot.ageN).toFixed(1) + '년' : '-', '평균 업력 (인허가 후 지난 해)'],
      [P(ageOld(tot)), `인허가 20년 이상 숙소 (30년 이상 ${P(tot.ageN ? tot.band[3] / tot.ageN : null)})`],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${esc(k[1])}</span></div>`).join('');
    const est = tot.rn - tot.rep;
    $(`${p}-age-est`).hidden = !est;
    $(`${p}-age-est`).textContent = est ? `※ 객실 수 안내: 객실을 셀 수 있는 숙소 ${fmt(tot.rn)}곳 중 ${fmt(est)}곳(${P(est / tot.rn)})은 인허가 자료에 객실 수가 비어 있어, 같은 업종 숙소의 객실 수 중앙값으로 추정해 더했습니다. 추정이 섞인 칸은 객실 숫자에 *를 붙였습니다.` : '';
    const bar = a => !a.ageN ? '<span class="agebar"></span>' : `<span class="agebar" title="${AGE_BANDS.map((b, i) => `${b[2]} ${a.band[i]}곳`).join(' · ')}">${a.band.map((v, i) => v ? `<i style="width:${v / a.ageN * 100}%;background:${AGE_BANDS[i][3]}"></i>` : '').join('')}</span>`;
    const line = a => `<td>${a.n ? fmt(a.n) : '-'}</td><td>${a.rn ? fmt(Math.round(a.rooms)) + (a.rep < a.rn ? '*' : '') : '—'}</td><td>${a.rn ? (a.rooms / a.rn).toFixed(1) : '—'}</td>`
      + `<td>${a.ageN ? (a.ageSum / a.ageN).toFixed(1) + '년' : '-'}</td><td><span class="agecell">${bar(a)}<b>${P(ageOld(a))}</b></span></td>`;
    $(`${p}-age-legend`).innerHTML = rows.length ? AGE_BANDS.map(b => `<span><i style="background:${b[3]};border-radius:2px"></i>${b[2]}</span>`).join('') : '';
    $(`${p}-age`).innerHTML = !rows.length ? '<tbody><tr><td>영업 중인 숙소가 없습니다.</td></tr></tbody>'
      : `<thead><tr><th>${head}</th><th>숙소</th><th>객실</th><th>숙소당 객실</th><th>평균 업력</th><th>업력 분포 · 20년 이상</th></tr></thead><tbody>`
      + rows.map(([nm, , a]) => `<tr><td>${nm}</td>${line(a)}</tr>`).join('')
      + `<tr class="sum"><td><b>합계</b></td>${line(tot).replace(/<td>([^<]*)<\/td>/g, '<td><b>$1</b></td>')}</tr></tbody>`;
    csvSet(`${p}-age`, [...csvHead, head, '영업 숙소', '객실(신고+추정)', '객실 신고 숙소', '객실 추정 숙소', '숙소당 객실', '평균 업력(년)', ...AGE_BANDS.map(b => `업력 ${b[2]}`), '업력 미상', '인허가 20년 이상 비율(%)'],
      rows.map(([, nm, a]) => [...csvLead, nm, a.n, a.rn ? Math.round(a.rooms) : '', a.rep, a.rn ? a.rn - a.rep : '', a.rn ? +(a.rooms / a.rn).toFixed(1) : '', a.ageN ? +(a.ageSum / a.ageN).toFixed(1) : '',
        ...a.band, a.n - a.ageN, ageOld(a) == null ? '' : Math.round(ageOld(a) * 100)]));
  }
  const typeCell = t => `<span class="sw" style="background:var(--c${catOf[t]})"></span>${esc(T[t].name)}`;
  const byTypeRows = by => [...by].sort((a, b) => b[1].rooms - a[1].rooms || b[1].n - a[1].n).map(([t, a]) => [typeCell(t), T[t].name, a]);
  function ageClear(p) {
    const c = ageCards[p]; c.redo = null; c.tok++;
    ['r', 'kpis', 'legend'].forEach(k => { $(`${p}-age-${k}`).innerHTML = ''; }); $(`${p}-age`).innerHTML = ''; $(`${p}-age-est`).hidden = true;
    $(`${p}-age-title`).textContent = '업종별 객실과 노후도'; csvSet(`${p}-age`, [], []);
  }
  // 반경 카드. p: 카드 id, pt: [lat, lon, …] 또는 null(고른 곳 없음), name: 표 제목에 쓸 이름, R: 반경(km) 목록
  async function renderAge(p, pt, name, R) {
    const c = ageCards[p];
    if (!pt) { ageClear(p); return; }
    c.redo = () => renderAge(p, pt, name, R);
    if (deferIfHidden(`${p}-age`, c.redo)) { c.tok++; return; }
    if (c.km == null || !R.includes(+c.km)) c.km = R.includes(3) ? 3 : R.at(-1);
    const km = +c.km;
    $(`${p}-age-r`).innerHTML = R.map(r => `<button data-km="${r}" aria-pressed="${r === km}">반경 ${kmLabel(r)}</button>`).join('');
    const [lat, lon] = pt, kx = 111.32 * Math.cos(lat * Math.PI / 180), tok = ++c.tok;
    const near = S.map((_, si) => si).filter(si => S[si].sggc.some(g => g && Math.hypot((g[0] - lat) * 110.95, (g[1] - lon) * kx) < km + 45));
    const det = await Promise.all(near.map(loadDetail));
    if (tok !== c.tok) return;
    const by = new Map();
    for (const d of det) for (const x of d.rows) {
      if (x[0] == null || x[13] || x[6] !== 0 || !state.types.has(x[2])) continue;
      if (((x[0] - lat) * 110.95) ** 2 + ((x[1] - lon) * kx) ** 2 > km * km) continue;
      ageAdd(by.get(x[2]) || by.set(x[2], ageAcc()).get(x[2]), x);
    }
    ageDraw(p, byTypeRows(by), '업종', `${name} 반경 ${kmLabel(km)} 업종별 객실과 노후도`, ['장소', '반경(km)'], [name, km]);
  }
  // 고른 지역(D·inDetail)의 영업 숙소(선택 업종)를 key(행)로 묶은 Map(key → 집계). 종합 카드와 리포트가 씀
  function regAgeGroup(key) {
    const by = new Map();
    if (D) for (const x of D.rows) {
      if (!inDetail(x) || x[6] !== 0 || !state.types.has(x[2])) continue;
      const k = key(x);
      ageAdd(by.get(k) || by.set(k, ageAcc()).get(k), x);
    }
    return by;
  }
  // 지역 카드(종합): 고른 지역 전체를 업종별로, 또는 산하 지역(광역 → 기초, 기초 → 읍·면·동, 읍·면·동 → 리)별로
  function renderRegAge() {
    const p = 'sum', c = ageCards[p];
    if (!c) return;
    if (!D) {
      ageClear(p);
      $(`${p}-age`).innerHTML = '<tbody><tr><td>광역이나 기초 지자체를 고르면 그 지역 숙소의 객실과 노후도를 업종별·산하 지역별로 보여 줍니다.</td></tr></tbody>';
      return;
    }
    c.redo = renderRegAge;
    const names = childNames(), lab = childLabel(), canChild = names.length > 0;
    if (c.km !== 'child' || !canChild) c.km = 'type';
    $(`${p}-age-r`).innerHTML = `<button data-km="type" aria-pressed="${c.km === 'type'}">전체 · 업종별</button>`
      + (canChild ? `<button data-km="child" aria-pressed="${c.km === 'child'}">${esc(lab)}별</button>` : '');
    const by = regAgeGroup(c.km === 'type' ? x => x[2] : childOfRow);
    const rn = regionName();
    if (c.km === 'type') { ageDraw(p, byTypeRows(by), '업종', `${rn} 업종별 객실과 노후도`, ['지역'], [rn]); return; }
    const nm = k => k == null || k < 0 || names[k] == null ? '미상' : names[k];
    const rows = [...by].sort((a, b) => (nm(a[0]) === '미상') - (nm(b[0]) === '미상') || b[1].rooms - a[1].rooms || b[1].n - a[1].n).map(([k, a]) => [esc(nm(k)), nm(k), a]);
    ageDraw(p, rows, lab, `${rn} ${lab}별 객실과 노후도`, ['지역'], [rn]);
  }
  const stnCount = (s, k) => s[6].reduce((a, c) => a + (state.types.has(c[0]) ? c[k + 1] : 0), 0);
  function renderStations() {
    if (!STN || !STN.st.length) { $('stn-sub').textContent = '역 자료가 아직 없습니다. 다음 데이터 갱신 후 표시됩니다.'; $('stn-sel').disabled = true; return; }
    const regs = U ? U.regs : [curReg()];
    const ids = stnInReg();
    if (!ids.includes(stnSel)) stnSel = ids.length ? ids.reduce((a, b) => stnCount(STN.st[b], 1) > stnCount(STN.st[a], 1) ? b : a) : -1;
    // 노선별로 묶은 목록. 여러 노선이 지나는 역은 노선마다 나옵니다
    const byName = (a, b) => STN.st[a][2].localeCompare(STN.st[b][2], 'ko');
    const groups = STN.lines.map((l, li) => [l[0], ids.filter(i => STN.st[i][5].includes(li)).sort(byName)])
      .filter(g => g[1].length).sort((a, b) => a[0].localeCompare(b[0], 'ko'));
    const none = ids.filter(i => !STN.st[i][5].length).sort(byName);
    if (none.length) groups.push(['노선 미확인', none]);
    $('stn-sel').innerHTML = groups.map(([name, xs]) => `<optgroup label="${esc(name)}">${xs.map(i => `<option value="${i}">${esc(STN.st[i][2])}</option>`).join('')}</optgroup>`).join('');
    $('stn-sel').disabled = !ids.length;
    if (stnSel >= 0) $('stn-sel').value = String(stnSel);
    $('stn-sub').textContent = !ids.length ? `${regionName()}에는 지하철·광역철도역이 없습니다.`
      : `${regionName()} 역 ${fmt(ids.length)}곳 · 선택 업종의 영업 숙소를 반경별로 셉니다.`;
    renderStation();
  }
  function renderStation() {
    const s = STN.st[stnSel];
    if (!s) { $('stn-kpis').innerHTML = ''; $('stn-table').innerHTML = ''; $('stn-lines').innerHTML = ''; $('stn-rail').textContent = ''; $('stn-table-title').textContent = '업종별 숙소 수'; renderAge('stn', null); drawRings(null); return; }
    const R = STN.r, place = s[3] >= 0 ? `${short(S[s[3]].name)} ${S[s[3]].sgg[s[4]]}` : '';
    $('stn-lines').innerHTML = s[5].map(li => `<span class="chip" style="padding-right:10px"><span class="sw" style="background:${STN.lines[li][1] || '#7f8c8d'}"></span>${esc(STN.lines[li][0])}</span>`).join(' ')
      + (place ? ` <small style="color:var(--muted)">${esc(place)}</small>` : '');
    $('stn-kpis').innerHTML = R.map((km, k) => `<div class="kpi"><b>${fmt(stnCount(s, k))}</b><span>반경 ${kmLabel(km)} 안 영업 숙소</span></div>`).join('');
    const kr = s[7], ym = k => `${k.slice(0, 4)}.${k.slice(4)}`, K = STN.kym || [];
    if (kr) {
      const ride = kr[0].reduce((a, b) => a + b, 0), goff = kr[1].reduce((a, b) => a + b, 0), nm = kr[0].filter((v, i) => v || kr[1][i]).length || 1;
      $('stn-rail').innerHTML = `<b>코레일 광역철도 승하차</b> ${ym(K[0])}~${ym(K[K.length - 1])}: 승차 ${fmt(ride)}명 · 하차 ${fmt(goff)}명 · 월평균 ${fmt(Math.round((ride + goff) / nm))}명`
        + ` (${ym(K[K.length - 1])} ${fmt(kr[0][kr[0].length - 1] + kr[1][kr[1].length - 1])}명). 서울교통공사 등 다른 운영기관 노선 이용객은 들어 있지 않습니다.`;
    } else $('stn-rail').textContent = K.length && !s[8] ? '코레일 승하차 자료가 없는 역입니다(코레일이 운영하지 않는 노선이거나 역 이름이 맞지 않음).' : '';
    const mr = s[8], MK = STN.mym || [];
    if (mr) {
      // 매일 쌓이는 자료라 이번 달은 진행 중: 월평균은 다 찬 달만으로
      const now = new Date(), cur = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`, part = MK.at(-1) === cur;
      const ride = mr[0].reduce((a, b) => a + b, 0), goff = mr[1].reduce((a, b) => a + b, 0);
      const full = MK.map((_, i) => i).filter(i => !(part && i === MK.length - 1) && (mr[0][i] || mr[1][i]));
      const avg = full.length ? full.reduce((a, i) => a + mr[0][i] + mr[1][i], 0) / full.length : 0;
      $('stn-rail').insertAdjacentHTML('beforeend', `${kr ? '<br>' : ''}<b>간선열차(KTX·ITX·무궁화 등) 승하차</b> ${ym(MK[0])}~${ym(MK.at(-1))}${part ? '(진행 중)' : ''}: 승차 ${fmt(ride)}명 · 하차 ${fmt(goff)}명 · 월평균 ${fmt(Math.round(avg))}명.`);
    }
    const rows = s[6].filter(c => state.types.has(c[0])).sort((a, b) => b[R.length] - a[R.length]);
    $('stn-table-title').textContent = `${s[2]} 업종별 숙소 수`;
    $('stn-table').innerHTML = `<thead><tr><th>업종</th>${R.map(km => `<th>${kmLabel(km)}</th>`).join('')}</tr></thead><tbody>`
      + rows.map(c => `<tr><td><span class="sw" style="background:var(--c${catOf[c[0]]})"></span>${esc(T[c[0]].name)}</td>${c.slice(1).map(v => `<td>${fmt(v)}</td>`).join('')}</tr>`).join('')
      + `<tr><td><b>합계</b></td>${R.map((_, k) => `<td><b>${fmt(stnCount(s, k))}</b></td>`).join('')}</tr></tbody>`;
    csvSet('stn-table', ['역', '업종', ...R.map(km => `반경 ${kmLabel(km)}`)], rows.map(c => [s[2], T[c[0]].name, ...c.slice(1)]));
    renderAge('stn', s, s[2], R);
    drawRings(s);
  }
  function drawRings(s, fly, kind = 'transit', R) {  // kind: 반경을 보여 줄 탭(역 = transit, 축제 = festival). 다른 탭에서는 그리지 않음. R: 반경(터미널)
    if (!mapReady || tab !== kind) return;
    const feats = [];
    if (s) {
      const [lat, lon] = s, kx = 111.32 * Math.cos(lat * Math.PI / 180);
      for (const km of R || (kind === 'festival' ? FEST : STN).r) {
        const g = []; for (let k = 0; k <= 72; k++) { const a = k / 72 * 2 * Math.PI; g.push([lon + km / kx * Math.sin(a), lat + km / 110.95 * Math.cos(a)]); }
        feats.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: g } },
          { type: 'Feature', properties: { l: kmLabel(km) }, geometry: { type: 'Point', coordinates: [lon, lat + km / 110.95] } });
      }
      const b = R ? R.at(-1) * 1.05 : 1.05;
      if (fly) map.fitBounds([[lon - b / kx, lat - b / 110.95], [lon + b / kx, lat + b / 110.95]], { padding: 30, duration: 800 });
    }
    map.getSource('stn-ring').setData({ type: 'FeatureCollection', features: feats });
  }
  function stnInReg() {
    const regs = U ? U.regs : [curReg()];
    return STN.st.map((_, i) => i).filter(i => regs.some(r => inReg(r, STN.st[i][3], STN.st[i][4])));
  }
  // 검색 상자: 입력하면 맞는 항목을 목록으로 보여주고, 누르거나 ↑↓·Enter로 고름. find(검색어) → {ids, html} 또는 null
  function searchBox(q, box, find, pick) {
    let ids = [], at = 0;
    const close = () => { box.hidden = true; ids = []; };
    const show = () => { const r = find(q.value.replace(/\s/g, '')); if (!r) return close(); ids = r.ids; at = 0; box.innerHTML = r.html; box.hidden = false; };
    const choose = i => { q.value = ''; close(); pick(i); };
    q.oninput = show; q.onfocus = show; q.onblur = () => setTimeout(close, 150);
    q.onkeydown = e => {
      if (box.hidden || !ids.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : ids.length - 1)) % ids.length;
        box.querySelectorAll('button[data-i]').forEach((b, k) => { b.setAttribute('aria-selected', String(k === at)); if (k === at) b.scrollIntoView({ block: 'nearest' }); });
      } else if (e.key === 'Enter') { e.preventDefault(); choose(ids[at]); }
      else if (e.key === 'Escape') close();
    };
    box.addEventListener('mousedown', e => { const b = e.target.closest('button[data-i]'); if (b) { e.preventDefault(); choose(+b.dataset.i); } });
  }
  // 이름이 검색어와 같은 것 → 검색어로 시작하는 것 → 가나다 순으로 15개까지
  function suggList(all, nm, q, item, what, nat) {
    const bare = n => n.replace(/역$/, '');
    const ids = all.sort((a, b) => (bare(nm(b)) === bare(q)) - (bare(nm(a)) === bare(q)) || nm(b).startsWith(q) - nm(a).startsWith(q) || nm(a).localeCompare(nm(b), 'ko')).slice(0, 15);
    return { ids, html: ids.map((i, k) => `<button type="button" role="option" data-i="${i}" aria-selected="${k === 0}">${item(i)}</button>`).join('')
      + (all.length > ids.length ? `<p class="note">${fmt(all.length - ids.length)}곳 더 있습니다. 더 입력해 좁혀 보세요.</p>` : '')
      || `<p class="note">${regionName()}에 맞는 ${what} 없습니다.${nat() ? ` 전국에는 ${fmt(nat())}곳 있습니다(위에서 광역을 전국으로).` : ''}</p>` };
  }
  // 역: 역·노선 이름에 검색어가 들어간 역 (공백 무시)
  searchBox($('stn-q'), $('stn-sugg'), q => {
    if (!STN || !q) return null;
    const nm = i => STN.st[i][2].replace(/\s/g, ''), hay = i => nm(i) + STN.st[i][5].map(li => STN.lines[li][0]).join('').replace(/\s/g, '');
    return suggList(stnInReg().filter(i => hay(i).includes(q)), nm, q, i => { const s = STN.st[i];
      return `<b>${esc(s[2])}</b><small>${s[5].map(li => `<span class="sw" style="background:${STN.lines[li][1] || '#7f8c8d'}"></span>${esc(STN.lines[li][0])}`).join(' ')}${s[3] >= 0 ? ` · ${esc(short(S[s[3]].name))} ${esc(S[s[3]].sgg[s[4]])}` : ''}</small>`; },
    '역이', () => STN.st.filter((_, i) => hay(i).includes(q)).length);
  }, i => { stnSel = i; renderStations(); drawRings(STN.st[i], true); });
  $('stn-sel').onchange = e => { stnSel = +e.target.value; renderStation(); drawRings(STN.st[stnSel], true); };
  getJSON('data/stations.json', null).then(d => { STN = d; renderStations(); renderOverview(); });

  /* ---------- 대중교통: 버스터미널 주변 숙소 (이름에 '터미널'이 들어간 곳만, build.py → bus.json) ---------- */
  let TRM = null, trmSel = -1;
  const trmCount = (t, k) => t[6].reduce((a, c) => a + (state.types.has(c[0]) ? c[k + 1] : 0), 0);
  function trmInReg() {
    const regs = U ? U.regs : [curReg()];
    return TRM.t.map((_, i) => i).filter(i => regs.some(r => inReg(r, TRM.t[i][4], TRM.t[i][5])));
  }
  function renderTerminals() {
    if (!TRM || !TRM.t.length) { $('trm-sub').textContent = '터미널 자료가 아직 없습니다. 다음 데이터 갱신 후 표시됩니다.'; $('trm-sel').disabled = true; return; }
    const ids = trmInReg();
    if (!ids.includes(trmSel)) trmSel = ids.length ? ids.reduce((a, b) => trmCount(TRM.t[b], 0) > trmCount(TRM.t[a], 0) ? b : a) : -1;
    $('trm-sel').innerHTML = ids.sort((a, b) => TRM.t[a][3].localeCompare(TRM.t[b][3], 'ko')).map(i => `<option value="${i}">${esc(TRM.t[i][3])}</option>`).join('');
    $('trm-sel').disabled = !ids.length;
    if (trmSel >= 0) $('trm-sel').value = String(trmSel);
    $('trm-sub').textContent = !ids.length ? `${regionName()}에는 지도에 등록된 버스터미널이 없습니다.`
      : `${regionName()} 터미널 ${fmt(ids.length)}곳 · 선택 업종의 영업 숙소를 반경별로 셉니다.`;
    renderTerminal();
  }
  function renderTerminal(fly) {
    const t = TRM.t[trmSel];
    if (!t) { $('trm-kpis').innerHTML = ''; $('trm-table').innerHTML = ''; $('trm-place').textContent = ''; $('trm-table-title').textContent = '업종별 숙소 수'; renderAge('trm', null); return; }
    const R = TRM.r;
    $('trm-place').textContent = t[4] >= 0 ? `${short(S[t[4]].name)} ${S[t[4]].sgg[t[5]]}` : '';
    $('trm-kpis').innerHTML = R.map((km, k) => `<div class="kpi"><b>${fmt(trmCount(t, k))}</b><span>반경 ${kmLabel(km)} 안 영업 숙소</span></div>`).join('');
    const rows = t[6].filter(c => state.types.has(c[0])).sort((a, b) => b[R.length] - a[R.length]);
    $('trm-table-title').textContent = `${t[3]} 업종별 숙소 수`;
    $('trm-table').innerHTML = `<thead><tr><th>업종</th>${R.map(km => `<th>${kmLabel(km)}</th>`).join('')}</tr></thead><tbody>`
      + rows.map(c => `<tr><td><span class="sw" style="background:var(--c${catOf[c[0]]})"></span>${esc(T[c[0]].name)}</td>${c.slice(1).map(v => `<td>${fmt(v)}</td>`).join('')}</tr>`).join('')
      + `<tr><td><b>합계</b></td>${R.map((_, k) => `<td><b>${fmt(trmCount(t, k))}</b></td>`).join('')}</tr></tbody>`;
    csvSet('trm-table', ['터미널', '업종', ...R.map(km => `반경 ${kmLabel(km)}`)], rows.map(c => [t[3], T[c[0]].name, ...c.slice(1)]));
    renderAge('trm', t, t[3], R);
    if (fly) drawRings(t, true, 'transit', R);
  }
  $('trm-sel').onchange = e => { trmSel = +e.target.value; renderTerminal(true); };
  busData.then(d => { if (d) TRM = { r: d.r, t: d.b.filter(b => b[2]) }; renderTerminals(); });

  /* ---------- 입지 분석: 법정 관광지·관광단지 주변 숙소 (전국관광지정보표준데이터, build.py → trrsrt.json) ---------- */
  // t = [lat, lon, 이름, 관광단지 1, si, gi, 수용인원, 지정일, 숙박시설 정보, [[업종, 1·3·5km 영업 숙소]], [1·3·5km 객실(전체 업종)]]
  let TRR = null, trrSel = -1;
  const trrCount = (t, k) => t[9].reduce((a, c) => a + (state.types.has(c[0]) ? c[k + 1] : 0), 0);
  const trrRatio = t => t[6] ? t[10][1] / (t[6] / 1e3) : null;  // 수용인원 1천 명당 반경 3km 객실
  function trrInReg() {
    const regs = U ? U.regs : [curReg()];
    return TRR.t.map((_, i) => i).filter(i => regs.some(r => inReg(r, TRR.t[i][4], TRR.t[i][5])));
  }
  function setTrrMap() {
    if (!TRR || !mapReady || !map.getSource('trr')) return;
    map.getSource('trr').setData({ type: 'FeatureCollection', features: TRR.t.map((t, i) => ({ type: 'Feature', properties: { i, k: t[3] }, geometry: { type: 'Point', coordinates: [t[1], t[0]] } })) });
    if (tab === 'tourist') drawRings(TRR.t[trrSel], true, 'tourist', TRR.r);  // 자료가 지도보다 먼저 온 경우
  }
  function renderTrr() {
    if (!TRR || !TRR.t.length) { $('trr-sub').textContent = '관광지 자료가 아직 없습니다. 다음 데이터 갱신 후 표시됩니다.'; $('trr-sel').disabled = true; return; }
    const ids = trrInReg().sort((a, b) => TRR.t[b][3] - TRR.t[a][3] || TRR.t[a][2].localeCompare(TRR.t[b][2], 'ko'));
    if (!ids.includes(trrSel)) trrSel = ids.length ? ids.reduce((a, b) => (TRR.t[b][6] || 0) > (TRR.t[a][6] || 0) ? b : a) : -1;
    $('trr-sel').innerHTML = ids.map(i => `<option value="${i}">${esc(TRR.t[i][2])}${TRR.t[i][3] ? ' (관광단지)' : ''}</option>`).join('');
    $('trr-sel').disabled = !ids.length;
    if (trrSel >= 0) $('trr-sel').value = String(trrSel);
    const nd = ids.filter(i => TRR.t[i][3]).length;
    $('trr-sub').textContent = !ids.length ? `${regionName()}에는 등록된 관광지·관광단지가 없습니다.`
      : `${regionName()} 관광지 ${fmt(ids.length - nd)}곳 · 관광단지 ${fmt(nd)}곳 · 선택 업종의 영업 숙소를 반경별로 셉니다.`;
    // 목록: 수용인원 1천 명당 반경 3km 객실이 적은 순(수용인원이 없는 곳은 뒤로). '인구감소·관심지역만'을 켜면 그 지역 관광지만
    const dOf = t => declOf({ si: t[4], gi: t[5] }), DN = ['', '인구감소지역', '관심지역'], declOnly = $('trr-decl').checked;
    const rows = ids.filter(i => !declOnly || dOf(TRR.t[i])).map(i => [i, trrRatio(TRR.t[i])]).sort((a, b) => (a[1] ?? Infinity) - (b[1] ?? Infinity));
    const place = t => t[4] >= 0 ? `${short(S[t[4]].name)} ${t[5] >= 0 ? S[t[4]].sgg[t[5]] : ''}` : '';
    $('trr-list-title').textContent = `${regionName()} 관광지·관광단지${declOnly ? '(인구감소·관심지역)' : ''}: 수용인원 대비 주변 객실이 적은 순`;
    const none = rows.filter(([i]) => !TRR.t[i][10][1]).length, thin = rows.filter(([, rt]) => rt != null && rt < 10).length;
    $('trr-gap').textContent = rows.length ? `${fmt(rows.length)}곳 중 반경 3km 안 객실이 없는 곳 ${fmt(none)}곳 · 수용인원 1천 명당 객실 10실 미만 ${fmt(thin)}곳` : '';
    $('trr-list').innerHTML = '<thead><tr><th>관광지</th><th>구분</th><th>지역</th><th>수용인원</th><th>3km 숙소</th><th>3km 객실</th><th>수용 1천 명당 객실</th></tr></thead><tbody>'
      + rows.map(([i, rt]) => { const t = TRR.t[i], d = dOf(t);
        return `<tr data-i="${i}" style="cursor:pointer"${i === trrSel ? ' class="sum"' : ''}><td>${esc(t[2])}</td><td>${t[3] ? '관광단지' : '관광지'}</td><td>${esc(place(t))}${d ? ` <span class="decl${d === 2 ? ' w' : ''}">${DN[d]}</span>` : ''}</td><td>${t[6] ? fmt(t[6]) : '·'}</td><td>${fmt(trrCount(t, 1))}</td><td>${fmt(t[10][1])}</td><td>${rt == null ? '·' : rt < 10 ? rt.toFixed(1) : fmt(Math.round(rt))}</td></tr>`; }).join('') + '</tbody>';
    csvSet('trr-list', ['관광지', '구분', '지역', '인구감소지역', '수용인원', '반경 3km 영업 숙소(선택 업종)', '반경 3km 객실(전체)', '수용인원 1천 명당 3km 객실', '지정일'],
      rows.map(([i, rt]) => { const t = TRR.t[i]; return [t[2], t[3] ? '관광단지' : '관광지', place(t), DN[dOf(t)], t[6] ?? '', trrCount(t, 1), t[10][1], rt == null ? '' : +rt.toFixed(2), t[7]]; }));
    renderTrrOne();
  }
  function renderTrrOne(fly) {
    const t = TRR.t[trrSel];
    if (!t) { $('trr-kpis').innerHTML = ''; $('trr-table').innerHTML = ''; $('trr-place').textContent = ''; $('trr-info').textContent = ''; $('trr-table-title').textContent = '업종별 숙소 수'; renderAge('trr', null); return; }
    const R = TRR.r;
    $('trr-place').textContent = t[4] >= 0 ? `${short(S[t[4]].name)} ${t[5] >= 0 ? S[t[4]].sgg[t[5]] : ''}` : '';
    $('trr-kpis').innerHTML = R.map((km, k) => `<div class="kpi"><b>${fmt(trrCount(t, k))}</b><span>반경 ${kmLabel(km)} 안 영업 숙소</span></div>`).join('')
      + `<div class="kpi"><b>${fmt(t[10][1])}</b><span>반경 3km 객실(전체 업종)</span></div><div class="kpi"><b>${t[6] ? fmt(t[6]) : '-'}</b><span>수용인원(지자체 입력)</span></div>`;
    $('trr-info').textContent = `${t[3] ? '관광단지' : '관광지'}${t[7] ? ` · ${t[7]} 지정` : ''}${t[8] ? ` · 단지 안 숙박시설: ${t[8]}` : ''}`;
    const rows = t[9].filter(c => state.types.has(c[0])).sort((a, b) => b[R.length] - a[R.length]);
    $('trr-table-title').textContent = `${t[2]} 업종별 숙소 수`;
    $('trr-table').innerHTML = `<thead><tr><th>업종</th>${R.map(km => `<th>${kmLabel(km)}</th>`).join('')}</tr></thead><tbody>`
      + rows.map(c => `<tr><td><span class="sw" style="background:var(--c${catOf[c[0]]})"></span>${esc(T[c[0]].name)}</td>${c.slice(1).map(v => `<td>${fmt(v)}</td>`).join('')}</tr>`).join('')
      + `<tr><td><b>합계</b></td>${R.map((_, k) => `<td><b>${fmt(trrCount(t, k))}</b></td>`).join('')}</tr></tbody>`;
    csvSet('trr-table', ['관광지', '업종', ...R.map(km => `반경 ${kmLabel(km)}`)], rows.map(c => [t[2], T[c[0]].name, ...c.slice(1)]));
    renderAge('trr', t, t[2], R);
    document.querySelectorAll('#trr-list tr[data-i]').forEach(tr => tr.classList.toggle('sum', +tr.dataset.i === trrSel));
    if (fly) drawRings(t, true, 'tourist', R);
  }
  $('trr-sel').onchange = e => { trrSel = +e.target.value; renderTrrOne(true); };
  $('trr-decl').onchange = () => renderTrr();
  $('trr-list').addEventListener('click', e => { const tr = e.target.closest('tr[data-i]'); if (!tr) return; trrSel = +tr.dataset.i; $('trr-sel').value = String(trrSel); renderTrrOne(true); });
  getJSON('data/trrsrt.json', null).then(d => { TRR = d; renderTrr(); setTrrMap(); });

  /* ---------- 축제: 축제 위치 반경 안 영업 숙소, 축제 달 외지인 (TourAPI 행사·축제, build.py → festivals.json) ---------- */
  // FEST.f: [lat, lon, 이름, si, gi, [[시작, 끝(YYYYMMDD)]…회차], 주소, 사진, 전화, [[업종, 0.5km, 1km, 3km, 5km]…], [객실 3km, 10km](FEST.rr)]
  let FEST = null, fSel = -1;
  const today = (d => d.getFullYear() * 1e4 + (d.getMonth() + 1) * 100 + d.getDate())(new Date());
  const ymd = d => `${String(d).slice(0, 4)}.${String(d).slice(4, 6)}.${String(d).slice(6)}`;
  const edSpan = ([a, b]) => ymd(a) + (b !== a ? '~' + (String(b).slice(0, 4) === String(a).slice(0, 4) ? ymd(b).slice(5) : ymd(b)) : '');
  const festState = f => { const [a, b] = f[5].at(-1); return a > today ? 1 : b >= today ? 0 : 2; };  // 0 진행 중, 1 예정, 2 끝남
  const FST = ['진행 중', '예정', '끝남'];
  const festCount = (f, k) => f[9].reduce((a, c) => a + (state.types.has(c[0]) ? c[k + 1] : 0), 0);
  const festPlace = f => f[4] >= 0 ? `${short(S[f[3]].name)} ${S[f[3]].sgg[f[4]]}` : S[f[3]].name;
  function festInReg() {
    const regs = U ? U.regs : [curReg()];
    return FEST.f.map((_, i) => i).filter(i => regs.some(r => inReg(r, FEST.f[i][3], FEST.f[i][4])));
  }
  function renderFest() {
    if (!FEST) return;
    if (!FEST.f.length) { $('fest-sub').textContent = '축제 자료가 아직 없습니다. 다음 데이터 갱신 후 표시됩니다.'; $('fest-sel').disabled = true; return; }
    const ids = festInReg();
    // 진행 중 → 예정(가까운 순) → 끝남(최근 순)
    const order = (a, b) => festState(FEST.f[a]) - festState(FEST.f[b]) || (festState(FEST.f[a]) === 2 ? FEST.f[b][5].at(-1)[1] - FEST.f[a][5].at(-1)[1] : FEST.f[a][5].at(-1)[0] - FEST.f[b][5].at(-1)[0]);
    ids.sort(order);
    if (!ids.includes(fSel)) fSel = ids.length ? ids[0] : -1;
    $('fest-sel').innerHTML = [0, 1, 2].map(k => [k, ids.filter(i => festState(FEST.f[i]) === k)]).filter(g => g[1].length)
      .map(([k, xs]) => `<optgroup label="${k === 2 ? '끝남 (다음 일정 미등록)' : FST[k]}">${xs.map(i => `<option value="${i}">${esc(FEST.f[i][2])} (${edSpan(FEST.f[i][5].at(-1)).slice(2)})</option>`).join('')}</optgroup>`).join('');
    $('fest-sel').disabled = !ids.length;
    if (fSel >= 0) $('fest-sel').value = String(fSel);
    const n = [0, 1].map(k => ids.filter(i => festState(FEST.f[i]) === k).length);
    $('fest-sub').textContent = !ids.length ? `${regionName()}에 등록된 축제가 없습니다.`
      : `${regionName()} 축제 ${fmt(ids.length)}개 (진행 중 ${fmt(n[0])} · 예정 ${fmt(n[1])}) · 선택 업종의 영업 숙소를 반경별로 셉니다.`;
    const R = FEST.r;
    $('fest-list-title').textContent = `${regionName()} 축제 목록`;
    $('fest-list').innerHTML = `<thead><tr><th>축제</th><th>최근 일정</th><th>상태</th><th>지역</th>${R.map(km => `<th>${kmLabel(km)}</th>`).join('')}</tr></thead><tbody>`
      + ids.map(i => { const f = FEST.f[i];
        return `<tr data-i="${i}" aria-selected="${i === fSel}"><td>${esc(f[2])}</td><td>${edSpan(f[5].at(-1))}</td><td>${FST[festState(f)]}</td><td>${esc(festPlace(f))}</td>${R.map((_, k) => `<td>${fmt(festCount(f, k))}</td>`).join('')}</tr>`; }).join('') + '</tbody>';
    festLayer();
    csvSet('fest-list', ['축제', '시작', '끝', '상태', '지역', '주소', ...R.map(km => `반경 ${kmLabel(km)} 숙소`)],
      ids.map(i => { const f = FEST.f[i]; return [f[2], ymd(f[5].at(-1)[0]), ymd(f[5].at(-1)[1]), FST[festState(f)], festPlace(f), f[6], ...R.map((_, k) => festCount(f, k))]; }));
    renderFestRisk();
    renderFestOne();
  }
  function renderFestOne() {
    const f = FEST.f[fSel], R = FEST.r;
    $('fest-list').querySelectorAll('tbody tr').forEach(tr => tr.setAttribute('aria-selected', String(+tr.dataset.i === fSel)));
    if (!f) { ['fest-info', 'fest-kpis', 'fest-table', 'fest-vis', 'fest-vis-note'].forEach(id => { $(id).innerHTML = ''; }); renderAge('fest', null); renderFestDiag(null); drawRings(null, false, 'festival'); return; }
    const st = festState(f), last = f[5].at(-1), dday = Math.round((new Date(ymd(last[0]).replace(/\./g, '-')) - new Date(ymd(today).replace(/\./g, '-'))) / 864e5);
    $('fest-info').innerHTML = (f[7] ? `<img src="${esc(f[7])}" alt="" loading="lazy" onerror="this.remove()">` : '')
      + `<div><b style="font-size:15px">${esc(f[2])}</b><br>${edSpan(last)} · <b>${st === 1 ? `D-${dday}` : FST[st]}</b><br>${esc(short(S[f[3]].name))} ${esc(f[6])}${f[8] ? `<br><small style="color:var(--muted)">문의 ${esc(f[8])}</small>` : ''}`
      + (f[5].length > 1 ? `<br><small style="color:var(--muted)">이전 회차: ${f[5].slice(0, -1).reverse().map(edSpan).join(', ')}</small>` : '') + '</div>';
    $('fest-kpis').innerHTML = R.map((km, k) => `<div class="kpi"><b>${fmt(festCount(f, k))}</b><span>반경 ${kmLabel(km)} 안 영업 숙소</span></div>`).join('');
    const rows = f[9].filter(c => state.types.has(c[0])).sort((a, b) => b[R.length] - a[R.length]);
    $('fest-table-title').textContent = `${f[2]} 업종별 숙소 수`;
    $('fest-table').innerHTML = `<thead><tr><th>업종</th>${R.map(km => `<th>${kmLabel(km)}</th>`).join('')}</tr></thead><tbody>`
      + rows.map(c => `<tr><td><span class="sw" style="background:var(--c${catOf[c[0]]})"></span>${esc(T[c[0]].name)}</td>${c.slice(1).map(v => `<td>${fmt(v)}</td>`).join('')}</tr>`).join('')
      + `<tr><td><b>합계</b></td>${R.map((_, k) => `<td><b>${fmt(festCount(f, k))}</b></td>`).join('')}</tr></tbody>`;
    csvSet('fest-table', ['축제', '업종', ...R.map(km => `반경 ${kmLabel(km)}`)], rows.map(c => [f[2], T[c[0]].name, ...c.slice(1)]));
    renderAge('fest', f, f[2], R);
    renderFestDiag(f);
    renderFestVis(f);
    drawRings(f, false, 'festival');
  }
  // 축제 달: 모은 회차는 실제 일정, 모으기 전 해는 가장 최근 회차와 같은 날짜에 열렸다고 추정
  function festMonths(f, months) {
    const got = new Map(f[5].map(e => [Math.floor(e[0] / 1e4), e])), [a0, b0] = f[5].at(-1), y0 = Math.floor(a0 / 1e4);
    const out = new Map();  // 'YYYYMM' → 0 실제, 1 추정
    const years = [...new Set(months.map(m => +m.slice(0, 4)))];
    for (const y of years) {
      const e = got.get(y), est = !e, [a, b] = e || [a0 + (y - y0) * 1e4, b0 + (y - y0) * 1e4];
      for (let m = Math.floor(a / 100); m <= Math.floor(b / 100); m = m % 100 === 12 ? m + 89 : m + 1) {
        const k = String(m); if (months.includes(k) && !(out.get(k) === 0)) out.set(k, est ? 1 : 0);
      }
    }
    return out;
  }
  function renderFestVis(f) {
    const ser = visits && visits.msgg ? (f[4] >= 0 ? visits.msgg[f[3]][f[4]] : visits.msido[f[3]]) : null;
    $('fest-vis-title').textContent = `${festPlace(f)} 월별 외지인 방문자와 축제 달`;
    if (!ser) { $('fest-vis').innerHTML = ''; $('fest-vis-note').textContent = '이 지역의 월별 방문자 자료가 없습니다.'; csvSet('fest-vis', ['월', '외지인 방문자 연인원'], []); return; }
    const M = visits.m, fm = festMonths(f, M), n = M.length;
    const W = 900, H = 260, L = 56, Rt = 12, Tp = 14, B = 26, iw = W - L - Rt, ih = H - Tp - B, bw = iw / n;
    const mx = Math.max(1, ...ser.filter(v => v != null)), step = niceStep(mx / 1e4) * 1e4, top = Math.ceil(mx / step) * step;
    const Y = v => Tp + ih - v / top * ih, unit = v => !v ? '0' : fmt(Math.round(v / 1e4)) + '만';
    let svg = '';
    for (let v = 0; v <= top; v += step) svg += `<line class="grid" x1="${L}" x2="${W - Rt}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${unit(v)}</text>`;
    M.forEach((m, i) => {
      const x = L + i * bw + bw * .15, w = bw * .7, v = ser[i], k = fm.get(m);
      if (k != null) svg += `<rect x="${L + i * bw}" y="${Tp}" width="${bw}" height="${ih}" fill="#e67e22" opacity="${k ? .07 : .14}"/>`;
      if (v) svg += `<rect x="${x}" y="${Y(v)}" width="${w}" height="${Tp + ih - Y(v)}" fill="${k == null ? 'var(--c0)' : '#e67e22'}" opacity="${(k ? .45 : 1) * (visits.mfull[i] ? 1 : .5)}"/>`;
      if (i % 3 === (n - 1) % 3) svg += `<text x="${x + w / 2}" y="${H - 8}" text-anchor="middle">${m.slice(2, 4)}.${m.slice(4)}${visits.mfull[i] ? '' : '*'}</text>`;
      svg += `<rect data-i="${i}" x="${L + i * bw}" y="${Tp}" width="${bw}" height="${ih}" fill="transparent"/>`;
    });
    $('fest-vis').innerHTML = svg;
    csvSet('fest-vis', ['월', '외지인 방문자 연인원', '축제 달', '진행 중'], M.map((m, i) => [`${m.slice(0, 4)}-${m.slice(4)}`, ser[i] ?? '', fm.has(m) ? (fm.get(m) ? '추정(예년 일정)' : 'Y') : '', visits.mfull[i] ? '' : 'Y']));
    attachTip($('fest-vis'), $('fest-vis-tip'), i => `<b>${M[i].slice(0, 4)}.${M[i].slice(4)}${visits.mfull[i] ? '' : ' (진행 중)'}</b><br>외지인 ${ser[i] == null ? '자료 없음' : fmt(Math.round(ser[i] / 1e4)) + '만 명(연인원)'}${fm.has(M[i]) ? `<br>${fm.get(M[i]) ? '축제 달(예년 일정으로 추정)' : '축제 달'}` : ''}`);
    // 참고: 축제 달 외지인이 같은 기간 나머지 달 평균보다 얼마나 많은지 (다 찬 달만)
    const full = M.map((_, i) => i).filter(i => visits.mfull[i] && ser[i] != null), on = full.filter(i => fm.has(M[i])), off = full.filter(i => !fm.has(M[i]));
    const avg = xs => xs.reduce((a, i) => a + ser[i], 0) / xs.length;
    const up = on.length && off.length ? (avg(on) / avg(off) - 1) * 100 : null;
    $('fest-vis-note').textContent = (up != null ? `참고: 최근 ${n}개월 중 축제 달(${on.length}개월) 외지인은 나머지 달 평균보다 ${up >= 0 ? '+' : ''}${up.toFixed(1)}%. 계절 요인·다른 행사도 함께 반영된 값이라 축제만의 효과로 읽으면 안 됩니다. ` : '')
      + `방문자는 ${f[4] >= 0 ? '시군구' : '광역'} 전체 외지인 방문자 연인원(한국관광공사 데이터랩)입니다. 막대 하나는 그 달 하루하루 센 방문자를 더한 값으로, 1월부터 쌓아 올린 값이 아니며 같은 사람이 사흘 머물면 3명으로 셉니다. 흐린 주황은 이 사이트가 그 해 일정을 모으기 전이라 가장 최근 회차와 같은 날짜로 추정한 달이고, *는 아직 다 모이지 않은 달입니다.`;
  }
  $('fest-sel').onchange = e => { fSel = +e.target.value; renderFestOne(); drawRings(FEST.f[fSel], true, 'festival'); };
  $('fest-list').addEventListener('click', e => { const tr = e.target.closest('tr[data-i]'); if (tr) { fSel = +tr.dataset.i; $('fest-sel').value = String(fSel); renderFestOne(); drawRings(FEST.f[fSel], true, 'festival'); } });
  searchBox($('fest-q'), $('fest-sugg'), q => {
    if (!FEST || !q) return null;
    const nm = i => FEST.f[i][2].replace(/\s/g, ''), hay = i => nm(i) + FEST.f[i][6].replace(/\s/g, '');
    return suggList(festInReg().filter(i => hay(i).includes(q)), nm, q, i => { const f = FEST.f[i];
      return `<b>${esc(f[2])}</b><small>${edSpan(f[5].at(-1))} · ${FST[festState(f)]} · ${esc(festPlace(f))}</small>`; },
    '축제가', () => FEST.f.filter((_, i) => hay(i).includes(q)).length);
  }, i => { fSel = i; renderFest(); drawRings(FEST.f[i], true, 'festival'); });
  function festLayer() {
    if (!mapReady || !FEST) return;
    map.getSource('fest').setData({ type: 'FeatureCollection', features: festInReg().map(i => ({ type: 'Feature', properties: { i, s: festState(FEST.f[i]) },
      geometry: { type: 'Point', coordinates: [FEST.f[i][1], FEST.f[i][0]] } })) });
  }
  /* ---------- 축제 숙박 수급 압박 조기경보: 축제 달의 하루 외지인 방문자를 반경 10km 객실로 나눈 값과, 그 달이 평소보다
     얼마나 붐비는지를 전국 축제끼리 백분위로 매김. 가격 자료가 없어 요금이 아니라 '요금이 오르기 쉬운 조건'만 봄 ----------
     점수 = 100 × (0.6 × 객실 1실당 하루 외지인의 백분위 + 0.4 × 평소 대비 배율의 백분위). 80 이상 높음, 60 이상 주의 */
  let riskAll = false, riskCache = null;
  const festMonth = f => {  // 최근 회차의 날짜가 가장 많이 걸친 달(YYYYMM)
    const [a, b] = f[5].at(-1).map(d => new Date(ymd(d).replace(/\./g, '-'))), c = {};
    for (let t = +a; t <= +b; t += 864e5) { const k = new Date(t).toISOString().slice(0, 7).replace('-', ''); c[k] = (c[k] || 0) + 1; }
    return Object.entries(c).sort((x, y) => y[1] - x[1])[0][0];
  };
  function festRiskAll() {  // 축제 번호 → { day, lift, perRoom, rooms, ym, score, grade } (자료가 되는 축제만)
    if (riskCache && riskCache.f === FEST) return riskCache.m;
    const m = new Map(), RR = FEST.rr || [], k10 = RR.indexOf(10);
    if (visits && visits.msgg && k10 >= 0) {
      const M = visits.m, full = M.map((_, i) => i).filter(i => visits.mfull[i]);
      FEST.f.forEach((f, i) => {
        const ser = f[4] >= 0 ? visits.msgg[f[3]]?.[f[4]] : null, rooms = f[10] ? f[10][k10] : 0;
        const [d0, d1] = f[5].at(-1).map(d => new Date(ymd(d).replace(/\./g, '-')));
        if (!ser || !rooms || (d1 - d0) / 864e5 + 1 > 31) return;  // 한 달 넘게 이어지는 전시·행사는 짧은 수요 집중이 아니라 뺌
        const mm = festMonth(f).slice(4), j = [...full].reverse().find(x => M[x].slice(4) === mm && ser[x] != null);
        const base = full.slice(-12).map(x => ser[x]).filter(v => v != null);
        if (j == null || base.length < 6) return;
        const days = new Date(+M[j].slice(0, 4), +M[j].slice(4), 0).getDate(), avg = base.reduce((a, b) => a + b, 0) / base.length;
        m.set(i, { day: ser[j] / days, lift: ser[j] / avg, perRoom: ser[j] / days / rooms, rooms, ym: M[j] });
      });
      const pr = key => { const xs = [...m.values()].map(v => v[key]).sort((a, b) => a - b);
        for (const v of m.values()) { const lo = xs.filter(x => x < v[key]).length, eq = xs.filter(x => x === v[key]).length; v['p_' + key] = (lo + eq / 2) / xs.length; } };
      pr('perRoom'); pr('lift');
      for (const v of m.values()) { v.score = Math.round(100 * (.6 * v.p_perRoom + .4 * v.p_lift)); v.grade = v.score >= 80 ? 2 : v.score >= 60 ? 1 : 0; }
    }
    riskCache = { f: FEST, m };
    return m;
  }
  const RISK_G = [['보통', 'var(--muted)'], ['주의', '#e67e22'], ['높음', 'var(--closed)']];
  function renderFestRisk() {
    const m = festRiskAll();
    $('frisk-sec').hidden = !m.size; if (!m.size) return;
    const ids = festInReg().filter(i => festState(FEST.f[i]) < 2 && m.has(i)).sort((a, b) => m.get(b).score - m.get(a).score || FEST.f[a][5].at(-1)[0] - FEST.f[b][5].at(-1)[0]);
    const n = [0, 1, 2].map(g => ids.filter(i => m.get(i).grade === g).length);
    const dday = f => Math.round((new Date(ymd(f[5].at(-1)[0]).replace(/\./g, '-')) - new Date(ymd(today).replace(/\./g, '-'))) / 864e5);
    const top = ids[0] != null ? FEST.f[ids[0]] : null;
    $('frisk-sub').textContent = `${regionName()} · 진행 중이거나 예정된 축제 ${fmt(ids.length)}개 · 압박 점수가 높은 순 (전국 축제 ${fmt(m.size)}개와 비교)`;
    $('frisk-kpis').innerHTML = [
      [`${fmt(n[2])}개`, '압박 높음 (점수 80 이상)'], [`${fmt(n[1])}개`, '주의 (60~79)'],
      [top ? esc(top[2]) : '-', top ? `가장 높은 축제 (${m.get(ids[0]).score}점, ${festState(top) ? 'D-' + dday(top) : '진행 중'})` : '대상 축제 없음'],
    ].map(k => `<div class="kpi"><b style="font-size:20px">${k[0]}</b><span>${k[1]}</span></div>`).join('');
    const show = riskAll ? ids : ids.slice(0, 15), ymL = ym => `${ym.slice(2, 4)}.${ym.slice(4)}`;
    $('frisk-table').innerHTML = !ids.length ? `<tbody><tr><td>${esc(regionName())}에 점수를 낼 수 있는 진행 중·예정 축제가 없습니다.</td></tr></tbody>`
      : '<thead><tr><th style="text-align:left">등급</th><th style="text-align:left">축제</th><th style="text-align:left">일정</th><th style="text-align:left">지역</th><th>축제 달 하루 외지인</th><th>평소 대비</th><th>반경 10km 객실</th><th>객실 1실당 하루 외지인</th><th>점수</th></tr></thead><tbody>'
      + show.map(i => { const f = FEST.f[i], v = m.get(i), st = festState(f);
        return `<tr data-i="${i}" style="cursor:pointer"${i === fSel ? ' class="sum"' : ''}><td style="text-align:left;color:${RISK_G[v.grade][1]};font-weight:700">${RISK_G[v.grade][0]}</td><td style="text-align:left">${esc(f[2])}</td>`
          + `<td style="text-align:left">${edSpan(f[5].at(-1)).slice(2)} <small style="color:var(--muted)">${st ? 'D-' + dday(f) : '진행 중'}</small></td><td style="text-align:left">${esc(festPlace(f))}</td>`
          + `<td>${fmt(Math.round(v.day))} <small style="color:var(--muted)">(${ymL(v.ym)})</small></td><td>${v.lift.toFixed(2)}배</td><td>${fmt(v.rooms)}</td><td>${v.perRoom.toFixed(1)}</td><td><b>${v.score}</b></td></tr>`; }).join('') + '</tbody>';
    $('frisk-more').hidden = ids.length <= 15;
    $('frisk-more').textContent = riskAll ? '상위 15개만 보기' : `전체 ${fmt(ids.length)}개 보기`;
    csvSet('frisk-table', ['등급', '점수', '축제', '시작', '끝', '상태', '지역', '기준 월(작년 같은 달)', '축제 달 하루 외지인', '평소 대비(배)', '반경 3km 객실', '반경 10km 객실', '객실 1실당 하루 외지인', '객실당 백분위', '평소 대비 백분위'],
      ids.map(i => { const f = FEST.f[i], v = m.get(i), e = f[5].at(-1); return [RISK_G[v.grade][0], v.score, f[2], ymd(e[0]), ymd(e[1]), FST[festState(f)], festPlace(f), `${v.ym.slice(0, 4)}-${v.ym.slice(4)}`,
        Math.round(v.day), +v.lift.toFixed(3), f[10][0], v.rooms, +v.perRoom.toFixed(2), Math.round(v.p_perRoom * 100), Math.round(v.p_lift * 100)]; }));
  }
  /* ---------- 숙박 전환 점검표: 고른 축제의 공급·프로그램·주변 여건·접근 요인을 전국(또는 같은 광역) 축제와 견줘 보여 줌 ----------
     전국 축제 시군구-월 313곳 회귀분석에서 이 요인들이 축제 달 숙박 비중 변화를 뚜렷이 설명하지 못해(R² 0.03), 유형을 단정하지
     않고 '점검할 신호'만 표시함 */
  let diagOld = null, diagTok = 0;
  const diagPct = (xs, x) => { const v = xs.filter(y => y != null); return v.length ? (v.filter(y => y < x).length + v.filter(y => y === x).length / 2) / v.length : null; };
  async function renderFestDiag(f) {
    const box = $('fdiag-body'), tok = ++diagTok;
    if (!f) { box.innerHTML = ''; csvSet('fdiag', [], []); return; }
    if (deferIfHidden('fdiag-body', () => renderFestDiag(f))) { ++diagTok; return; }
    const rk = festRiskAll().get(FEST.f.indexOf(f)), RR = FEST.rr || [], k10 = RR.indexOf(10);
    // 노후: 시군구 객실 가운데 인허가 20년 이상 숙소의 몫(전국 시군구 백분위, 객실 100실 이상)
    diagOld ||= S.flatMap(sd => (sd.rage || []).filter(r => r && r[0] >= 100).map(r => r[1] / r[0]));
    const rg = f[4] >= 0 ? (S[f[3]].rage || [])[f[4]] : null, old = rg && rg[0] ? rg[1] / rg[0] : null;
    // 주변 관광지: 같은 광역 축제들과 비교(반경 10km 안 TourAPI 관광지)
    const tour = (await loadTour(f[3])).filter(t => t[2] === 0);
    if (tok !== diagTok) return;
    const near = (lat, lon) => { const kx = 111.32 * Math.cos(lat * Math.PI / 180); return tour.filter(t => ((t[0] - lat) * 110.95) ** 2 + ((t[1] - lon) * kx) ** 2 <= 100).length; };
    const tn = near(f[0], f[1]), tAll = FEST.f.filter(g => g[3] === f[3]).map(g => near(g[0], g[1]));
    const seoul = Math.hypot((f[0] - 37.5663) * 110.95, (f[1] - 126.9779) * 111.32 * Math.cos(f[0] * Math.PI / 180));
    const e = f[5].at(-1), d0 = new Date(ymd(e[0]).replace(/\./g, '-')), d1 = new Date(ymd(e[1]).replace(/\./g, '-')), days = Math.round((d1 - d0) / 864e5) + 1;
    const night = f[11] ? f[11][0] : undefined, P = x => x == null ? '' : ` · 상위 ${Math.max(1, Math.round((1 - x) * 100))}%`;
    // 참고: 축제 달 숙박 비중 효과(관광수요지수, 그 달 − 나머지 달 평균 − 같은 달 전국 시군구 변화의 중위)
    let eff = null;
    if (kix && f[4] >= 0) {
      const j = kix.ix.findIndex(x => x[0] === '2102'), mo = festMonth(f), t = kix.months.indexOf(mo);
      const dl = v => { if (!v || v[t] == null) return null; const r = v.filter((x, i) => i !== t && x != null); return r.length >= 8 ? v[t] - r.reduce((a, b) => a + b, 0) / r.length : null; };
      if (j >= 0 && t >= 0) { const me = dl(kix.v[`${f[3]}:${f[4]}`]?.[j]), all = Object.entries(kix.v).filter(([k]) => k.includes(':')).map(([, v]) => dl(v[j])).filter(x => x != null).sort((a, b) => a - b);
        if (me != null && all.length) eff = [me - all[all.length >> 1], `${mo.slice(0, 4)}.${mo.slice(4)}`]; }
    }
    // [영역, 항목, 값, 비교, 신호(1 = 점검)]
    const rows = [
      ['공급', '반경 10km 객실 1실당 하루 외지인', rk ? rk.perRoom.toFixed(1) + '명' : '-', rk ? `전국 축제${P(rk.p_perRoom)}` : '방문자·객실 자료 없음', rk ? rk.p_perRoom >= .75 : null],
      ['공급', '반경 10km 객실', k10 >= 0 && f[10] ? fmt(f[10][k10]) + '실' : '-', '신고값, 빈 칸은 업종 중앙값', null],
      ['공급', '시군구 객실 중 인허가 20년 이상 숙소 몫', old == null ? '-' : Math.round(old * 100) + '%', old == null ? '' : `전국 시군구${P(diagPct(diagOld, old))}`, old == null ? null : diagPct(diagOld, old) >= .75],
      ['프로그램', '야간 운영(20시 이후)', night === 1 ? '있음' : night === 0 ? '없음' : '확인 안 됨', f[11] && f[11][1] ? `운영시간: ${f[11][1]}` : '관광공사 소개정보 없음', night === 0],
      ['프로그램', '축제 기간', days + '일', days <= 1 ? '하루짜리는 숙박 동기가 약함' : '', days <= 1],
      ['주변 여건', '반경 10km 관광지', tn + '곳', `같은 광역 축제${P(diagPct(tAll, tn))}`, diagPct(tAll, tn) <= .25],
      ['접근', '서울에서 직선거리', Math.round(seoul) + 'km', seoul < 150 ? '수도권 당일 왕복권' : '', seoul < 150],
    ];
    const flags = { 공급: 0, 프로그램: 0, '주변 여건': 0, 접근: 0 };
    rows.forEach(r => { if (r[4]) flags[r[0]]++; });
    const on = Object.entries(flags).filter(([, n]) => n);
    box.innerHTML = `<p class="sub" style="margin-bottom:10px">${on.length ? `점검 신호: ${on.map(([k, n]) => `<b>${esc(k)}</b> ${n}개`).join(' · ')}` : '두드러진 점검 신호가 없습니다.'}${eff ? ` · 참고: 축제 달(${eff[1]}) 숙박 비중 지수 변화 <b>${eff[0] >= 0 ? '+' : '−'}${Math.abs(eff[0]).toFixed(1)}</b> (계절 보정)` : ''}</p>`
      + '<div class="tablewrap"><table><thead><tr><th style="text-align:left">영역</th><th style="text-align:left">항목</th><th>값</th><th style="text-align:left">비교</th><th>점검</th></tr></thead><tbody>'
      + rows.map(r => `<tr><td style="text-align:left">${esc(r[0])}</td><td style="text-align:left">${esc(r[1])}</td><td>${esc(r[2])}</td><td style="text-align:left;white-space:normal;color:var(--muted)">${esc(r[3])}</td><td>${r[4] ? '<b style="color:#e67e22">●</b>' : r[4] === false ? '<span style="color:var(--muted)">·</span>' : ''}</td></tr>`).join('') + '</tbody></table></div>';
    csvSet('fdiag', ['축제', '영역', '항목', '값', '비교', '점검 신호'], rows.map(r => [f[2], r[0], r[1], r[2], r[3], r[4] ? 'Y' : '']));
  }
  $('frisk-table').addEventListener('click', e => { const tr = e.target.closest('tr[data-i]'); if (!tr) return;
    fSel = +tr.dataset.i; renderFest(); drawRings(FEST.f[fSel], true, 'festival'); $('fest-sel').closest('.card').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  $('frisk-more').onclick = () => { riskAll = !riskAll; renderFestRisk(); };
  getJSON('data/festivals.json', null).then(d => { FEST = d || { r: [], f: [] }; renderFest(); if (tab === 'festival') drawRings(FEST.f[fSel], true, 'festival'); });

  /* ---------- 국립공원: 공원 안·경계 1/3/5km 숙소와 월별 운영 중 숙소 추이 (build.py → park_lodging.json) ---------- */
  // PARK.parks[i] = {name, km2, bbox, regs:[[si, gi]…], rows:[[업종, 범위(0 안·1~3 경계 1/3/5km), 인허가 YYYYMM, 폐업 YYYYMM, 상태]…]}
  let PARK = null, pSel = -1, pBand = 1, parkLoading = false;
  const PBAND = ['공원 안', '경계 1km 이내', '3km 이내', '5km 이내'];
  const parkName = p => p.name.replace(/국립공원$/, '');
  function parkInReg() {
    const regs = U ? U.regs : [curReg()];
    return PARK.parks.map((_, i) => i).filter(i => regs.some(r => r.si < 0 || PARK.parks[i].regs.some(([si, gi]) => inReg(r, si, gi))));
  }
  function loadPark() {
    if (PARK || parkLoading) return;
    parkLoading = true;
    getJSON('data/park_lodging.json', null).then(d => { PARK = d || { bands: [], parks: [] }; renderPark(); if (tab === 'park') showPark(true); });
  }
  function renderPark() {
    if (!PARK) return;
    if (!PARK.parks.length) { $('park-sub').textContent = '국립공원 자료가 아직 없습니다. 다음 데이터 갱신 후 표시됩니다.'; $('park-sel').disabled = true; return; }
    const ids = parkInReg().sort((a, b) => PARK.parks[a].name.localeCompare(PARK.parks[b].name, 'ko'));
    if (!ids.includes(pSel)) pSel = ids.length ? ids[0] : -1;
    $('park-sel').innerHTML = ids.map(i => `<option value="${i}">${esc(PARK.parks[i].name)}</option>`).join('');
    $('park-sel').disabled = !ids.length;
    if (pSel >= 0) $('park-sel').value = String(pSel);
    $('park-sub').textContent = ids.length ? `${regionName()}에 걸친 국립공원 ${ids.length}곳 · 선택 업종 기준` : `${regionName()}에는 국립공원이 없습니다(경계 1km 안 숙소의 주소 기준).`;
    renderParkOne();
  }
  function renderParkOne() {
    const p = PARK.parks[pSel];
    if (!p) { ['park-kpis', 'park-table', 'park-chart', 'park-note', 'park-meta'].forEach(id => { $(id).innerHTML = ''; }); $('park-vis-card').hidden = true; showPark(false); return; }
    const rows = p.rows.filter(r => state.types.has(r[0])), live = rows.filter(r => r[4] === 0);
    const within = (b, xs) => xs.filter(r => r[1] <= b).length;
    $('park-meta').textContent = `지도상 면적 약 ${fmt(p.km2)}㎢ · ${p.regs.slice(0, 4).map(([si, gi]) => `${short(S[si].name)} ${S[si].sgg[gi]}`).join(', ')}${p.regs.length > 4 ? ` 외 ${p.regs.length - 4}곳` : ''}`;
    $('park-kpis').innerHTML = PBAND.map((n, b) => `<div class="kpi"><b>${fmt(within(b, live))}</b><span>${b ? `공원 ${n}` : n} 영업 숙소</span></div>`).join('');
    const byT = new Map();
    for (const r of live) (byT.get(r[0]) || byT.set(r[0], [0, 0, 0, 0]).get(r[0])).forEach((_, b, a) => { if (r[1] <= b) a[b]++; });
    const tr = [...byT].sort((a, b) => b[1][3] - a[1][3]);
    $('park-table-title').textContent = `${p.name} 업종별 영업 숙소 수`;
    $('park-table').innerHTML = `<thead><tr><th>업종</th>${PBAND.map(n => `<th>${n}</th>`).join('')}</tr></thead><tbody>`
      + tr.map(([t, c]) => `<tr><td><span class="sw" style="background:var(--c${catOf[t]})"></span>${esc(T[t].name)}</td>${c.map(v => `<td>${fmt(v)}</td>`).join('')}</tr>`).join('')
      + `<tr><td><b>합계</b></td>${PBAND.map((_, b) => `<td><b>${fmt(within(b, live))}</b></td>`).join('')}</tr></tbody>`;
    csvSet('park-table', ['국립공원', '업종', ...PBAND], tr.map(([t, c]) => [p.name, T[t].name, ...c]));
    drawParkChart(p, rows.filter(r => r[1] <= pBand));
    drawParkVis(p, within(pBand, live));
    showPark(false);
  }
  // 월별 탐방객(국립공원공단, 공개된 공원만): 막대 + 최근 12개월 합계와 탐방객 1만 명당 숙소
  function drawParkVis(p, nLive) {
    const V = p.vis || [], card = $('park-vis-card');
    card.hidden = !V.length; if (!V.length) return;
    const n = V.length, W = 900, H = 220, L = 60, R = 10, Tp = 12, B = 24, iw = W - L - R, ih = H - Tp - B, bw = iw / n;
    const mx = Math.max(1, ...V.map(x => x[1])), e = 10 ** Math.floor(Math.log10(mx / 4)), st = [1, 2, 5, 10].map(k => k * e).find(k => mx / k <= 5), top = Math.ceil(mx / st) * st;
    const Y = v => Tp + ih - v / top * ih, ym = m => `${String(m).slice(0, 4)}.${String(m).slice(4)}`, man = v => v >= 1e4 ? `${(v / 1e4).toFixed(v >= 1e5 ? 0 : 1)}만` : fmt(v);
    let g = '';
    for (let v = 0; v <= top; v += st) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${man(v)}</text>`;
    V.forEach(([m, v], i) => {
      g += `<rect x="${L + i * bw + bw * .12}" y="${Y(v)}" width="${bw * .76}" height="${Tp + ih - Y(v)}" fill="#2e7d32" opacity=".7"/>`;
      if (m % 100 === 1) g += `<text x="${L + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle">${Math.floor(m / 100)}</text>`;
      g += `<rect data-i="${i}" x="${L + i * bw}" y="${Tp}" width="${bw}" height="${ih}" fill="transparent"/>`;
    });
    $('park-vis').innerHTML = g;
    const yo = i => V.findIndex(x => x[0] === V[i][0] - 100);
    attachTip($('park-vis'), $('park-vis-tip'), i => { const j = yo(i), d = j >= 0 && V[j][1] ? (V[i][1] / V[j][1] - 1) * 100 : null;
      return `<b>${ym(V[i][0])}</b><br>탐방객 ${fmt(V[i][1])}명${d == null ? '' : `<br>전년 동월 ${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(0)}%`}`; });
    const last = V.slice(-12), sum = last.reduce((a, x) => a + x[1], 0);
    $('park-vis-title').textContent = `${p.name} 월별 탐방객`;
    $('park-vis-note').textContent = `최근 12개월(${ym(last[0][0])}~${ym(last.at(-1)[0])}) 탐방객 ${fmt(sum)}명 · 탐방객 1만 명당 ${PBAND[pBand]} 영업 숙소 ${sum ? (nLive / (sum / 1e4)).toFixed(1) : '-'}곳(선택 업종). `
      + `출처: 국립공원공단 탐방객 통계(${PARK.vis_table || '공공데이터포털'}), 탐방지역별 일별 집계를 달마다 더한 값. 자료는 공단이 표를 새로 올릴 때 갱신됩니다.`;
  }
  // 운영 중 = 인허가 달부터 폐업한 달 전까지(휴업 포함). 폐업일이 없는 폐업 시설은 언제까지 있었는지 몰라 뺍니다
  function drawParkChart(p, rows) {
    document.querySelectorAll('#park-band button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.v === pBand)));
    const now = new Date(), Y0 = now.getFullYear() - 10, n = (now.getFullYear() - Y0) * 12 + now.getMonth() + 1;
    const mi = v => (Math.floor(v / 100) - Y0) * 12 + v % 100 - 1, lab = i => `${Y0 + Math.floor(i / 12)}.${String(i % 12 + 1).padStart(2, '0')}`;
    const diff = new Array(n + 1).fill(0), nw = new Array(n).fill(0);
    for (const r of rows) {
      if (!r[2] || r[4] === 2 && !r[3]) continue;
      const a = mi(r[2]), e = r[4] === 2 ? mi(r[3]) : n;
      if (a >= 0 && a < n) nw[a]++;
      if (e > 0 && a < e) { diff[Math.max(0, a)]++; diff[Math.min(n, e)]--; }
    }
    const stock = []; let acc = 0; for (let i = 0; i < n; i++) { acc += diff[i]; stock.push(acc); }
    const W = 900, H = 280, L = 52, R = 40, Tp = 14, B = 26, iw = W - L - R, ih = H - Tp - B, bw = iw / n;
    const mx = Math.max(1, ...stock), st = niceStep(mx), top = Math.ceil(mx / st) * st, nmx = Math.max(1, ...nw), nst = niceStep(nmx), ntop = Math.ceil(nmx / nst) * nst;
    const Y = v => Tp + ih - v / top * ih, Yn = v => Tp + ih - v / ntop * ih, X = i => L + i * bw + bw / 2;
    let svg = '';
    for (let v = 0; v <= top; v += st) svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${fmt(v)}</text>`;
    for (let v = 0; v <= ntop; v += nst) svg += `<text x="${W - R + 6}" y="${Yn(v) + 4}" style="fill:var(--c0)">${fmt(v)}</text>`;
    nw.forEach((v, i) => { if (v) svg += `<rect x="${L + i * bw + bw * .15}" y="${Yn(v)}" width="${bw * .7}" height="${Tp + ih - Yn(v)}" fill="var(--c0)" opacity="${i === n - 1 ? .25 : .45}"/>`; });
    svg += `<path d="${stock.map((v, i) => `${i ? 'L' : 'M'}${X(i)},${Y(v)}`).join('')}" fill="none" stroke="#2e7d32" stroke-width="2.4"/>`;
    for (let i = 0; i < n; i++) {
      if (i % 12 === 0) svg += `<text x="${X(i)}" y="${H - 8}" text-anchor="middle">${Y0 + i / 12}</text>`;
      svg += `<rect data-i="${i}" x="${L + i * bw}" y="${Tp}" width="${bw}" height="${ih}" fill="transparent"/>`;
    }
    $('park-chart').innerHTML = svg;
    attachTip($('park-chart'), $('park-tip'), i => `<b>${lab(i)}${i === n - 1 ? ' (진행 중)' : ''}</b><br>운영 중 ${fmt(stock[i])}곳<br>신규 인허가 ${fmt(nw[i])}곳`);
    $('park-chart-title').textContent = `${p.name} ${PBAND[pBand]} 운영 중 숙소 추이 (월말)`;
    const chg = k => { const a = stock[n - 1 - k], b = stock[n - 1]; return a == null ? '' : `${k / 12}년 전보다 ${b - a >= 0 ? '+' : ''}${fmt(b - a)}곳(${a ? (b - a >= 0 ? '+' : '') + ((b - a) / a * 100).toFixed(1) + '%' : '-'})`; };
    $('park-note').textContent = `지금 ${fmt(stock[n - 1])}곳: ${[chg(12), chg(60)].filter(Boolean).join(', ')}. 운영 중은 인허가 달부터 폐업한 달 전까지로 셌고 휴업 시설도 들어갑니다. 폐업일이 없는 폐업 시설은 뺐습니다. 마지막 달은 진행 중입니다.`;
  }
  function showPark(fly) {
    if (!mapReady || !map.getLayer('park-sel')) return;
    const p = PARK && tab === 'park' ? PARK.parks[pSel] : null;
    map.setFilter('park-sel', ['==', ['get', 'park'], p ? p.name : '']);
    map.setLayoutProperty('park-sel', 'visibility', p ? 'visible' : 'none');
    if (p && fly) map.fitBounds([[p.bbox[0], p.bbox[1]], [p.bbox[2], p.bbox[3]]], { padding: 40, duration: 800 });
  }
  const pickPark = i => { pSel = i; $('park-sel').value = String(i); renderParkOne(); showPark(true); };
  $('park-sel').onchange = e => pickPark(+e.target.value);
  $('park-band').addEventListener('click', e => { const b = e.target.closest('button'); if (b && PARK) { pBand = +b.dataset.v; renderParkOne(); } });
  searchBox($('park-q'), $('park-sugg'), q => {
    if (!PARK || !q) return null;
    const nm = i => parkName(PARK.parks[i]);
    return suggList(parkInReg().filter(i => nm(i).includes(q)), nm, q, i => `<b>${esc(PARK.parks[i].name)}</b><small>${PARK.parks[i].regs.slice(0, 3).map(([si, gi]) => `${short(S[si].name)} ${S[si].sgg[gi]}`).join(', ')}</small>`,
      '국립공원이', () => PARK.parks.filter(p => parkName(p).includes(q)).length);
  }, i => { pSel = i; renderPark(); showPark(true); });

  /* ---------- 방한 외래관광객 (전국, 월별·국적별) ---------- */
  // 월별 값(YYYYMM)을 분기·연도로 합산. 마지막 기간에 달이 덜 찼으면 진행 중(점선·*)으로 표시
  const PER_NAME = { m: '월별', q: '분기별', y: '연도별' };
  function perAgg(months, series, per) {
    const keyOf = k => per === 'y' ? k.slice(0, 4) : per === 'q' ? `${k.slice(2, 4)}.${Math.ceil(+k.slice(4) / 3)}Q` : `${k.slice(2, 4)}.${k.slice(4)}`;
    const labels = [], cnt = [], vals = series.map(() => []);
    months.forEach((k, i) => {
      const key = keyOf(k);
      if (labels[labels.length - 1] !== key) { labels.push(key); cnt.push(0); vals.forEach(v => v.push(0)); }
      cnt[cnt.length - 1]++; series.forEach((s, j) => { vals[j][vals[j].length - 1] += s[i]; });
    });
    const full = { m: 1, q: 3, y: 12 }[per];
    return { labels, vals, partial: cnt.map(c => c < full) };
  }
  let arrPer = 'm';
  $('arr-per').addEventListener('click', e => { const x = e.target.closest('button'); if (x) { arrPer = x.dataset.v; renderArrivals(); } });
  function renderArrivals() {
    $('arr-sec').hidden = !arrivals;
    if (!arrivals) return;
    const { months, total, top } = arrivals, n = months.length, sum = (arr, a, b) => arr.slice(Math.max(0, a), b).reduce((p, q) => p + q, 0);
    const ym = k => `${k.slice(0, 4)}.${k.slice(4)}`, l12 = sum(total, n - 12, n), p12 = sum(total, n - 24, n - 12);
    const y19 = months.reduce((s, k, i) => s + (k.startsWith('2019') ? total[i] : 0), 0);
    const yoy = (a, b) => b ? (a >= b ? '+' : '') + ((a / b - 1) * 100).toFixed(1) + '%' : '-';
    const man = v => fmt(Math.round(v / 1e4)) + '만';
    $('arr-kpis').innerHTML = [
      [man(l12), `최근 12개월 (${ym(months[n - 12] || months[0])}~${ym(months[n - 1])})`],
      [yoy(l12, p12), '직전 12개월 대비'],
      [man(total[n - 1]), `${ym(months[n - 1])} (전년 동월 ${yoy(total[n - 1], total[n - 13])})`],
      [y19 ? (l12 / y19 * 100).toFixed(0) + '%' : '-', '2019년 연간 대비 (최근 12개월)'],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${k[1]}</span></div>`).join('');
    $('arr-sub').textContent = `${ym(months[0])}~${ym(months[n - 1])} 입국자 수입니다. 지역별 숙소 수요의 배경으로 보세요.`;
    const P = perAgg(months, [total], arrPer);
    document.querySelectorAll('#arr-per button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === arrPer)));
    $('arr-title').textContent = PER_NAME[arrPer] + ' 방한 외래관광객' + (P.partial[P.partial.length - 1] ? ' (* 진행 중)' : '');
    lineChart($('arr'), $('arr-tip'), P.labels, [{ name: '방한 외래관광객', color: 'var(--c0)', vals: P.vals[0] }],
      { div: 1e4, partial: P.partial, unit: v => !v ? '0' : fmt(Math.round(v / 1e4)) + '만', tip: v => fmt(v) + '명' });
    // CSV: 차트와 같은 기간 단위로 전체와 국적별 상위 10
    const PT = perAgg(months, [total, ...top.map(t => t.n)], arrPer);
    csvSet('arr', ['기간', '방한 외래관광객', ...top.map(t => t.name), '진행 중'], PT.labels.map((l, i) => [l, ...PT.vals.map(v => v[i]), PT.partial[i] ? 'Y' : '']));
    const rows = top.map(t => ({ name: t.name, v: sum(t.n, n - 12, n), p: sum(t.n, n - 24, n - 12) }));
    $('arr-top-title').textContent = `국적별 상위 10 · 최근 12개월 (괄호는 직전 12개월 대비)`;
    $('arr-top').innerHTML = rowsHTML(rows.map(r => ({ name: r.name, value: r.v, label: man(r.v), extra: `${pc1(r.v / l12)} · ${yoy(r.v, r.p)}` })), {});
    csvSet('arr-top', ['국적', '최근 12개월', '직전 12개월', '증감률(%)', '비중(%)'], rows.map(r => [r.name, r.v, r.p, r.p ? ((r.v / r.p - 1) * 100).toFixed(2) : '', (r.v / l12 * 100).toFixed(2)]));
  }
  const pc1 = x => (x * 100).toFixed(1) + '%';

  /* ---------- 종합: 한 지역의 요약과 연구에서 쓰는 지표 ----------
     입지계수(LQ), 업종 다양도(전국 업종 수로 정규화한 Shannon), 3년 생존율, 계절 편중(Gini), 역세권 비율, 방문자 대비 숙소 밀도.
     비교 대상(전국 시군구 또는 광역)에서의 백분위를 함께 보여줌. 상태는 '영업', 업종은 업종 필터를 따름 */
  let ovCache = null;
  function areaTable() {  // 시군구별 [업종별 영업 수, 3년 코호트, 그중 3년 안 폐업, 최근 3년 신규, 최근 3년 폐업, 3년 전 기준 재고, 지난해 활동·신생·소멸]
    const sig = [...state.types].join(',');
    if (ovCache && ovCache.sig === sig) return ovCache.t;
    // 변이할당분석용 업종별 재고: s0 = ${Y0}년 말, s1 = ${Y1}년 말 (인허가 연도 ≤ 그해, 그해까지 폐업하지 않음; 휴업 포함)
    // 신생률·소멸률(통계청 기업생멸행정통계 방식): 지난해 활동 = 연말 운영 + 그해 폐업(폐업일 없는 폐업 기록은 뺌)
    const t = {}, Y3 = yNow - 3, C0 = yNow - 6, C1 = yNow - 4, Y0 = SS_Y0, Y1 = SS_Y1, YB = yNow - 1,
      at = (si, gi) => (t[si + ':' + gi] ||= { a: T.map(() => 0), co: 0, c3: 0, nw: 0, cl: 0, base: 0, s0: T.map(() => 0), s1: T.map(() => 0), act: 0, bn: 0, dn: 0 });
    for (const c of cube) {
      if (!state.types.has(c[2])) continue;
      const x = at(c[0], c[1]);
      if (c[3] === 0) x.a[c[2]] += c[5];
      if (c[4] >= C0 && c[4] <= C1 && c[3] < 2) x.co += c[5];  // 폐업은 폐업일이 있는 것만 아래 close에서 더함(생존 곡선과 같은 규칙)
      if (c[4] > Y3) x.nw += c[5];
      if (c[3] < 2 && c[4] && c[4] <= Y3) x.base += c[5];
      if (c[4] && c[4] <= Y0) x.s0[c[2]] += c[5];
      if (c[4] && c[4] <= Y1) x.s1[c[2]] += c[5];
      if (c[3] < 2 && c[4] && c[4] <= YB) { x.act += c[5]; if (c[4] === YB) x.bn += c[5]; }
    }
    for (const c of close) {
      if (!state.types.has(c[2])) continue;
      const x = at(c[0], c[1]);
      if (c[4] && c[4] <= Y0 && c[3] <= Y0) x.s0[c[2]] -= c[5];
      if (c[4] && c[4] <= Y1 && c[3] <= Y1) x.s1[c[2]] -= c[5];
      if (c[4] >= C0 && c[4] <= C1) { x.co += c[5]; if (c[3] - c[4] <= 3) x.c3 += c[5]; }
      if (c[3] > Y3) x.cl += c[5];
      if (c[4] && c[4] <= Y3 && c[3] > Y3) x.base += c[5];
      if (c[4] && c[4] <= YB && c[3] >= YB) { x.act += c[5]; if (c[4] === YB) x.bn += c[5]; if (c[3] === YB) x.dn += c[5]; }
    }
    ovCache = { sig, t };
    return t;
  }
  const SS_Y1 = yNow - 1, SS_Y0 = yNow - 4;  // 변이할당분석 기간: 다 끝난 최근 3개 연도
  const gini = xs => { const n = xs.length, m = xs.reduce((a, b) => a + b, 0) / n; let d = 0; for (const a of xs) for (const b of xs) d += Math.abs(a - b); return m ? d / (2 * n * n * m) : null; };
  function ovStats(keys, natA, sidoMon, nat) {  // keys: ['si:gi', …] → 지표 묶음. sidoMon: 광역 단위 월별 방문객. nat: 전국 업종별 s0/s1
    const t = areaTable(), a = T.map(() => 0), s0 = T.map(() => 0), s1 = T.map(() => 0);
    let co = 0, c3 = 0, nw = 0, cl = 0, base = 0, v0 = 0, v1 = 0, nv = 0, ne = 0, n1 = 0, nn = 0, hs = 0, nb = 0, nk = 0, ng = 0, ns = 0, sdgOK = true, act = 0, bn = 0, dn = 0, rooms = 0, roomOK = true;
    const ny = (meta.stock_years || []).length, roomsLastYear = ny && meta.stock_years[ny - 1] === yNow - 1;  // 객실: 지난해 말 운영 숙소(stk)
    const mon = visits && visits.m ? visits.m.map(() => 0) : null; let monOK = !!mon;
    for (const k of keys) {
      const x = t[k]; const [si, gi] = k.split(':').map(Number);
      if (x) { x.a.forEach((v, i) => { a[i] += v; s0[i] += x.s0[i]; s1[i] += x.s1[i]; }); co += x.co; c3 += x.c3; nw += x.nw; cl += x.cl; base += x.base; act += x.act; bn += x.bn; dn += x.dn; }
      const stk = (S[si].stk || [])[gi]; if (stk && roomsLastYear) { for (const e of stk) if (state.types.has(e[0])) rooms += e[2 * ny]; } else roomOK = false;
      const v = (S[si].visg || [])[gi]; if (v) { v0 += v[0]; v1 += v[1]; nv++; }
      const ms = visits && visits.msgg ? visits.msgg[si][gi] : null;
      if (mon && ms) ms.forEach((m, i) => { if (m == null) monOK = false; else mon[i] += m; }); else if (mon) monOK = false;
      const nr = STN && STN.near ? STN.near[k] : null; if (nr) { ne += nr[0]; n1 += nr[2]; hs += nr[3] || 0; nb += nr[4] || 0; nk += nr[5] || 0; ng += nr[6] || 0; nn++; if (nr.length > 7) ns += nr[7]; else sdgOK = false; }
    }
    const n = a.reduce((p, q) => p + q, 0), N = natA.reduce((p, q) => p + q, 0);
    const lq = a.map((v, i) => v >= 10 && natA[i] ? (v / n) / (natA[i] / N) : null);
    const ps = a.filter(v => v > 0).map(v => v / n), K = natA.filter(v => v > 0).length;
    const H = -ps.reduce((p, q) => p + q * Math.log(q), 0);
    let g = null, pk = null;  // 계절 편중(지니)과 성수기 집중도(최대 월 ÷ 월평균): 같은 최근 12개월
    const season = xs => { g = gini(xs); const m = xs.reduce((p, q) => p + q, 0) / 12; pk = m ? Math.max(...xs) / m : null; };
    if (sidoMon) { const full = visits.m.map((_, i) => i).filter(i => visits.mfull[i]).slice(-12); if (full.length === 12 && full.every(i => sidoMon[i] != null)) season(full.map(i => sidoMon[i])); }
    else if (monOK && mon) { const full = visits.m.map((_, i) => i).filter(i => visits.mfull[i]).slice(-12); if (full.length === 12) season(full.map(i => mon[i])); }
    // 변이할당분석(Dunn 1960): 실제 증감 = 전국 성장 효과 + 업종 구성 효과 + 지역 고유 효과
    let ss = null;
    if (nat) {
      const G0 = nat.s0.reduce((p, q) => p + q, 0), G1 = nat.s1.reduce((p, q) => p + q, 0), g = G0 ? G1 / G0 - 1 : 0, b0 = s0.reduce((p, q) => p + q, 0);
      if (b0 >= 20) {
        let ns = 0, im = 0, rs = 0;
        s0.forEach((x, i) => { if (!x) return; const gi = nat.s0[i] ? nat.s1[i] / nat.s0[i] - 1 : 0; ns += x * g; im += x * (gi - g); rs += x * ((s1[i] / x - 1) - gi); });
        const newTypes = s1.reduce((p, q, i) => p + (s0[i] ? 0 : q), 0);  // 기준 연도에 없던 업종의 증가는 지역 고유 효과로
        ss = { b0, d: s1.reduce((p, q) => p + q, 0) - b0, ns, im, rs: rs + newTypes };
      }
    }
    return { n, a, lq, v0: nv ? v0 : null, v1: nv ? v1 : null, ss, rsr: ss ? ss.rs / ss.b0 : null,
      hansen: ne >= 20 ? hs / ne : null,
      dens: nv && v0 ? n / (v0 / 1e6) : null, fdens: nv && v1 ? n / (v1 / 1e6) : null, fshare: nv && v0 + v1 ? v1 / (v0 + v1) : null,
      growth: base ? (nw - cl) / base : null, surv: co >= 20 ? 1 - c3 / co : null, even: n && K > 1 ? H / Math.log(K) : null,
      gini: g, peak: pk, station: ne >= 20 ? n1 / ne : null, sdg: ne >= 20 && sdgOK && meta.transit ? ns / ne : null,
      birth: act >= 20 ? bn / act : null, death: act >= 20 ? dn / act : null, rooms: roomOK && keys.length ? rooms : null,
      bus: ne >= 20 && meta.transit ? nb / ne : null, busgood: nk >= 20 ? ng / nk : null };
  }
  // 종합 지표: site/indicators.json에서 [키, 이름, 표시, 산식, 근거]를 만듦(산식의 {…}는 연도 등으로 바꿈)
  const ovVars = { C0: yNow - 6, C1: yNow - 4, SS_Y0, SS_Y1, Y1: yNow - 1, POP: meta.pop_ym ? meta.pop_ym.slice(0, 4) + '.' + meta.pop_ym.slice(4) : '-' };
  const ovFmt = ({ d = 0, pct, sign, u = '' }) => v => (sign && v >= 0 ? '+' : '') + (pct ? (v * 100).toFixed(d) + '%' : v.toFixed(d) + u);
  const OV = IND.list.map(x => [x.id, x.name, ovFmt(x.fmt || {}), x.formula.replace(/\{(\w+)\}/g, (m, k) => ovVars[k] ?? m), x.source]);
  const OV_EASY = { ...IND.notes, ...Object.fromEntries(IND.list.map(x => [x.id, x.easy])) };
  const OV_META = Object.fromEntries(IND.list.map(x => [x.id, x]));
  // 카드 설명은 'i' 단추에 넣어 숫자가 먼저 보이게 함(마우스를 올리거나 눌러서 읽음)
  const tip = t => `<button type="button" class="info" aria-label="설명: ${esc(t)}" data-tip="${esc(t)}">i</button>`;
  // 휴대폰 Safari는 단추를 눌러도 포커스가 가지 않아 눌러서 여닫게 함
  document.addEventListener('click', e => { const t = e.target.closest('.info');
    document.querySelectorAll('.info.on').forEach(x => { if (x !== t) x.classList.remove('on'); }); if (t) t.classList.toggle('on'); });
  function spark(vals, lo = 0) {  // 작은 추세선: 최근 값들을 lo(기본 0)~최댓값 축에 그림
    const W = 120, H = 30, mx = Math.max(lo + 1, ...vals), x = i => (i / (vals.length - 1) * W).toFixed(1), y = v => (H - 2 - (v - lo) / (mx - lo) * (H - 4)).toFixed(1);
    const pts = vals.map((v, i) => `${x(i)},${y(v)}`).join(' ');
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,${H} ${pts} ${W},${H}"/><polyline points="${pts}"/></svg>`;
  }
  // 종합 지표 계산: 지역 r의 값(me), 비교 대상 안 백분위(P)·중위, 전국 전체(natP). 종합·정책 맥락 탭이 함께 씀
  // 시군구 유형(build.py add_typology): 기초 하나일 때만
  const TYP = meta.typology, typOf = r => TYP && r && r.si >= 0 && r.gi >= 0 && r.grp == null ? (S[r.si].typ || [])[r.gi] ?? null : null;
  function ovFor(r, mode) {  // mode: 'all' 전국 시군구 | 'decl' 인구감소지역끼리 | 'type' 같은 유형끼리(기초 하나일 때)
    const natA = T.map(() => 0), nat = { s0: T.map(() => 0), s1: T.map(() => 0) };
    for (const x of Object.values(areaTable())) x.a.forEach((v, i) => { natA[i] += v; nat.s0[i] += x.s0[i]; nat.s1[i] += x.s1[i]; });
    const keysOf = q => q.si < 0 ? S.flatMap((sd, si) => sd.sgg.map((_, gi) => `${si}:${gi}`)) : (gisOf(q) || S[q.si].sgg.map((_, gi) => gi)).map(gi => `${q.si}:${gi}`);
    const msido = si => visits && visits.msido ? visits.msido[si] : null;
    const natMon = visits && visits.msido ? visits.m.map((_, i) => S.reduce((a, _s, si) => a == null || msido(si)?.[i] == null ? null : a + msido(si)[i], 0)) : null;
    const me = ovStats(keysOf(r), natA, r.si < 0 ? natMon : r.gi < 0 && r.grp == null ? msido(r.si) : null, nat);
    me.k21 = kixAvg(r, '21'); me.k2102 = kixAvg(r, '2102'); me.k1107 = kixAvg(r, '1107');
    // 주민등록인구(월말): 전국·광역은 광역 값, 기초·묶음은 시군구 값의 합
    const sumOr = xs => xs.every(x => x) ? xs.reduce((a, b) => a + b, 0) : null;
    const popOf = q => q.si < 0 ? sumOr(S.map(sd => sd.pop)) : q.gi < 0 && q.grp == null ? S[q.si].pop || null : sumOr(gisOf(q).map(gi => (S[q.si].popg || [])[gi]));
    // 광역·전국의 방문객은 광역 단위 집계를 씀(시군구 값을 더하면 여러 시군구를 다닌 사람이 중복됨)
    // 인천 '옛 중구·동구·서구'처럼 방문객을 묶음 단위로만 가진 묶음(own)도 그 값을 씀
    const sidoVis = q => q.si < 0 ? S.reduce((a, sd) => a && sd.vis ? [a[0] + sd.vis[0], a[1] + sd.vis[1]] : null, [0, 0]) : q.gi < 0 && q.grp == null ? S[q.si].vis
      : q.grp != null && S[q.si].groups[q.grp].own ? S[q.si].groups[q.grp].vis || null : undefined;
    const fixVis = (p, q) => { const v = sidoVis(q); if (v === undefined) return p; p.v0 = v ? v[0] : null; p.v1 = v ? v[1] : null;
      p.dens = v && v[0] ? p.n / (v[0] / 1e6) : null; p.fdens = v && v[1] ? p.n / (v[1] / 1e6) : null; p.fshare = v && v[0] + v[1] ? v[1] / (v[0] + v[1]) : null; return p; };
    const addPop = (p, q) => { fixVis(p, q); const pop = popOf(q); p.tfi = pop ? p.n / (pop / 1e3) : null; p.tpi = pop && p.v0 != null ? p.v0 / 365 / (pop / 1e3) : null;
      p.rtfi = pop && p.rooms != null ? p.rooms / (pop / 1e3) : null; return p; };
    addPop(me, r);
    // 비교 대상: 기초(또는 묶음)는 전국 시군구, 광역은 광역끼리, 전국은 없음
    const peerLevel = r.si < 0 ? null : r.gi >= 0 || r.grp != null ? 'sgg' : 'sido';
    const declPeers = peerLevel === 'sgg' && mode === 'decl', myTyp = mode === 'type' ? typOf(r) : null;
    const peers = !peerLevel ? [] : peerLevel === 'sgg'
      ? S.flatMap((sd, si) => sd.sgg.map((_, gi) => [si, gi])).filter(([si, gi]) => myTyp != null ? (S[si].typ || [])[gi] === myTyp : !declPeers || declOf({ si, gi }) === 1)
        .map(([si, gi]) => { const p = ovStats([`${si}:${gi}`], natA, null, nat); p.k21 = kixAvg({ si, gi }, '21'); p.k2102 = kixAvg({ si, gi }, '2102'); p.k1107 = kixAvg({ si, gi }, '1107'); return addPop(p, { si, gi }); })
      : S.map((_, si) => { const p = ovStats(keysOf({ si, gi: -1 }), natA, msido(si), nat); p.k21 = kixAvg({ si, gi: -1 }, '21'); p.k2102 = kixAvg({ si, gi: -1 }, '2102'); p.k1107 = kixAvg({ si, gi: -1 }, '1107'); return addPop(p, { si, gi: -1 }); });
    // 백분위: 같은 값은 그 가운데 순위로(0%처럼 값이 같은 곳이 많을 때 위로 쏠리지 않게)
    const pctile = (key, v) => { const xs = peers.map(p => p[key]).filter(x => x != null); return v == null || xs.length < 5 ? null : (xs.filter(x => x < v).length + xs.filter(x => x === v).length / 2) / xs.length; };
    // 기준값: 비교 대상의 중위값(극단값에 덜 흔들림)과 전국 전체 값(전국을 한 지역으로 본 값)
    const median = key => { const xs = peers.map(p => p[key]).filter(x => x != null).sort((a, b) => a - b), m = xs.length >> 1;
      return xs.length < 5 ? null : xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2; };
    const natP = r.si < 0 ? null : addPop(ovStats(keysOf({ si: -1, gi: -1 }), natA, natMon, nat), { si: -1, gi: -1 });
    const peerName = peerLevel === 'sgg' ? (myTyp != null ? `같은 유형(${TYP.types[myTyp].name})` : declPeers ? '인구감소지역' : '전국 시군구') : '광역';
    const P = {}; for (const [k] of OV) P[k] = pctile(k, me[k]);
    return { me, P, median, natP, peerLevel, peerName, declPeers };
  }
  function renderOverview() {
    if (tab !== 'summary') return;  // 시군구 전체를 계산하므로 탭을 열었을 때만
    const r = unionOn() ? null : curReg();  // 읍·면·동을 골랐으면 그 시군구, 드롭다운 묶음(광주시 등)은 묶음 그대로
    if (!r) { $('sum-title').textContent = '종합'; $('sum-sub').textContent = '합쳐 보기 중에는 종합을 낼 수 없습니다. 상단에서 지역 하나를 고르세요.'; ['sum-text', 'sum-grid', 'sum-table'].forEach(id => { $(id).innerHTML = ''; }); return; }
    const { me, P, median, natP, peerLevel, peerName, declPeers } = ovFor(r, peerMode);
    $('peer-seg').hidden = peerLevel !== 'sgg';
    document.querySelectorAll('#peer-seg button').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.v === peerMode)); if (b.dataset.v === 'type') b.hidden = typOf(r) == null; });
    const refLine = (key, f) => { const md = median(key), nv = natP && key !== 'n' ? natP[key] : null;
      return md == null && nv == null ? '' : `<small class="ref">${md != null ? `${peerName} 중위 <b>${f(md)}</b>` : ''}${md != null && nv != null ? ' · ' : ''}${nv != null ? `전국 전체 <b>${f(nv)}</b>` : ''}</small>`; };
    $('sum-title').innerHTML = `종합 · ${esc(regLabel(r))}${declBadge(r)}`;
    $('sum-sub').textContent = `${state.types.size < T.length ? '선택한 업종 · ' : ''}영업 중인 숙소 기준. 막대의 표시는 ${peerLevel ? peerName + ' 중 위치(오른쪽일수록 값이 큼)' : '전국이라 비교 대상 없음'}입니다. 매일 새벽 갱신된 자료로 즉시 계산합니다.`;
    // 영업 숙소 카드의 추세선: 타임라인과 같은 '그 해 말 운영 중(휴업 포함)' 최근 11개 연말(읍·면·동을 고르면 시군구와 맞지 않아 생략)
    const tl = state.dong < 0 ? tlSeries().openY.slice(-11) : null, tl0 = tl && tl[0];
    const trend = tl && tl0 ? `<div class="trend">${spark(tl)}<small>${yNow - 10}년 말 대비 <b>${(tl[10] >= tl0 ? '+' : '−') + Math.abs((tl[10] / tl0 - 1) * 100).toFixed(0)}%</b></small></div>` : '';
    $('sum-grid').innerHTML = [`<div class="sumcard"><h4>영업 숙소${tip(OV_EASY.n)}</h4><b>${fmt(me.n)}곳</b>${trend}<small>연간 외지인 ${me.v0 != null ? fmt(Math.round(me.v0 / 1e4)) + '만' : '-'} · 외국인 ${me.v1 != null ? fmt(Math.round(me.v1 / 1e4)) + '만'  : '-'} 명(방문자 연인원)</small>${refLine('n', v => fmt(Math.round(v)) + '곳')}</div>`]
      .concat(OV.filter(([k]) => me[k] != null).map(([k, nm, f]) => { const v = me[k], p = P[k];
        const why = v != null ? '' : '자료 없음';
        const approx = /^k(21|1107)/.test(k) && kixApprox(r) ? '<small>일반구 값의 단순 평균(근사)</small>' : '';
        return `<div class="sumcard"><h4>${esc(nm)}${OV_EASY[k] ? tip(OV_EASY[k]) : ''}</h4><b>${v == null ? '-' : f(v)}</b>${p != null ? `<div class="pbar"><i style="left:calc(${p * 100}% - 1px)"></i></div><small>${peerName} 중 상위 ${Math.max(1, Math.round((1 - p) * 100))}%</small>` : why ? `<small>${why}</small>` : ''}${refLine(k, f)}${approx}</div>`; })).join('');
    // 특화 업종(LQ ≥ 1.2, 10곳 이상)
    const spec = me.lq.map((q, i) => [q, i]).filter(([q]) => q != null && q >= 1.2).sort((x, y) => y[0] - x[0]).slice(0, 3);
    $('sum-grid').insertAdjacentHTML('beforeend', `<div class="sumcard"><h4>특화 업종 (입지계수 LQ)${tip(OV_EASY.lq)}</h4>${spec.length ? spec.map(([q, i]) => `<div style="display:flex;justify-content:space-between;font-size:14px"><span>${esc(T[i].name)}</span><b style="font-size:16px;display:inline">${q.toFixed(2)}</b></div>`).join('') : '<b>-</b>'}<small>LQ = (지역 업종 비중) ÷ (전국 업종 비중). 1.2 이상·10곳 이상만. Isard(1960) 지역분석의 입지계수</small></div>`);
    $('sum-grid').insertAdjacentHTML('beforeend', typeCard(r));
    if (me.ss) {
      const sg = v => (v >= 0 ? '+' : '−') + fmt(Math.abs(Math.round(v)));
      $('sum-grid').insertAdjacentHTML('beforeend', `<div class="sumcard"><h4>숙소 증감 분해 (변이할당분석, ${SS_Y0}→${SS_Y1}년 말)${tip(OV_EASY.ss)}</h4><b>${sg(me.ss.d)}곳</b>
        <div style="font-size:13px;line-height:1.7;margin-top:6px">전국 성장 효과 ${sg(me.ss.ns)}<br>업종 구성 효과 ${sg(me.ss.im)}<br>지역 고유 효과 ${sg(me.ss.rs)}</div>
        <small>기준 재고 ${fmt(me.ss.b0)}곳(휴업 포함). Dunn(1960) 변이할당분석</small></div>`);
    }
    // 처음에는 핵심 4개(영업 숙소·외지인 대비 숙소·순증률·생존율)만, 나머지는 '더 보기'
    const nCards = $('sum-grid').children.length;
    $('sum-more').hidden = nCards <= 4;
    $('sum-more').textContent = $('sum-grid').classList.contains('all') ? '접기' : `지표 더 보기 (${nCards - 4}개)`;
    // 한눈에 보기 문장
    const F = Object.fromEntries(OV.map(o => [o[0], o[2]]));
    const hiP = k => P[k] != null && P[k] >= .8, loP = k => P[k] != null && P[k] <= .2, top = k => `${peerName} 상위 ${Math.max(1, Math.round((1 - P[k]) * 100))}%`;
    const L = [`영업 숙소 ${fmt(me.n)}곳${me.dens != null ? `, 외지인 방문자 연인원 100만 명당 ${me.dens.toFixed(1)}곳${P.dens != null ? `(${top('dens')})` : ''}` : ''}.`];
    if (spec.length) L.push(`${spec.map(([q, i]) => `${T[i].name}(${q.toFixed(1)}배)`).join(', ')} 비중이 전국보다 높아 이 업종에 특화돼 있습니다.`);
    if (hiP('growth')) L.push(`최근 3년 숙소가 빠르게 늘었습니다(순증 ${F.growth(me.growth)}, ${top('growth')}).`);
    else if (loP('growth')) L.push(`최근 3년 숙소 증가가 더딘 편입니다(순증 ${F.growth(me.growth)}).`);
    if (loP('surv')) L.push(`새로 연 숙소의 3년 생존율이 낮습니다(${F.surv(me.surv)}): 진입과 이탈이 잦은 시장입니다.`);
    else if (hiP('surv')) L.push(`새로 연 숙소의 3년 생존율이 높습니다(${F.surv(me.surv)}).`);
    if (hiP('gini')) L.push(`방문자가 특정 달에 몰리는 편이라(계절 편중 ${top('gini')}) 성수기·비수기 차이가 큽니다.`);
    else if (loP('gini')) L.push('방문자가 연중 고르게 오는 편입니다.');
    // 0%가 많은 비교 대상에서는 0%도 백분위가 높게 나오므로 값이 있을 때만 '좋다'고 씀
    if (hiP('station') && me.station > 0) L.push(`숙소 ${F.station(me.station)}가 역에서 직선 1km 안에 있어 역 가까이에 숙소가 많은 편입니다.`);
    else if (loP('station') || me.station === 0) L.push(`역에서 직선 1km 안에 있는 숙소가 ${F.station(me.station || 0)}로, 숙소가 역에서 떨어져 있는 편입니다(자동차 이용 비중이 클 수 있음).`);
    if (hiP('k2102')) L.push(`숙박 비중 지수가 높아(${me.k2102.toFixed(1)}) 머무는 방문객이 많은 지역입니다.`);
    if (me.ss && peerLevel) {
      const big = [['전국 추세로 설명되는 몫', me.ss.ns], ['업종 구성으로 설명되는 몫', me.ss.im], ['전국 추세·업종 구성으로 설명되지 않는 몫(지역 고유 효과, 원인은 별도 확인 필요)', me.ss.rs]].sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]))[0];
      L.push(`${SS_Y0}→${SS_Y1}년 숙소 ${me.ss.d >= 0 ? '증가' : '감소'}(${me.ss.d >= 0 ? '+' : ''}${fmt(Math.round(me.ss.d))}곳)에서 가장 큰 부분은 ${big[0]}입니다(변이할당분석${P.rsr != null ? `, 지역 고유 효과 ${top('rsr')}` : ''}).`);
    }
    // 올해 vs 작년 같은 기간(읍·면·동을 고르면 시군구 종합과 맞지 않아 생략)
    const yc = state.dong < 0 ? ytdCounts() : null;
    if (yc) {
      const sum = a => T.reduce((s, _, i) => state.types.has(i) ? [s[0] + a[i][0], s[1] + a[i][1]] : s, [0, 0]), n = sum(yc.nw), c = sum(yc.cl);
      L.push(`올해(1월 1일~${yc.md.replace('-', '월 ')}일) 신규 인허가 ${fmt(n[0])}곳(작년 같은 기간 ${ytdChg(n[0], n[1])}), 폐업 ${fmt(c[0])}곳(${ytdChg(c[0], c[1])}).`);
      if (r.si < 0) {  // 전국: 업종 대분류 가운데 신규가 가장 많이 는·준 곳(작년 같은 기간 100곳 이상)
        const g = CATS.map(() => [0, 0]); T.forEach((_, i) => { if (state.types.has(i)) { g[catOf[i]][0] += yc.nw[i][0]; g[catOf[i]][1] += yc.nw[i][1]; } });
        const big = g.map((v, i) => [v[0] / v[1] - 1, i, v]).filter(x => x[2][1] >= 100).sort((a, b) => b[0] - a[0]);
        if (big.length > 1) L.push(`신규가 가장 크게 는 업종은 ${CATS[big[0][1]]}(${ytdChg(big[0][2][0], big[0][2][1])}, ${fmt(big[0][2][0])}곳), 가장 크게 준 업종은 ${CATS[big.at(-1)[1]]}(${ytdChg(big.at(-1)[2][0], big.at(-1)[2][1])})입니다.`);
      }
    }
    if (r.si < 0 && meta.brief) {
      // 전국: 노후 숙소(영업 1천 곳 이상 업종 가운데 인허가 20년 넘은 비중이 가장 큰 곳)
      const old = meta.brief.age.map((a, i) => [a[0] ? a[1] / a[0] : 0, i, a[0]]).filter(x => x[2] >= 1000 && state.types.has(x[1])).sort((a, b) => b[0] - a[0])[0];
      if (old && old[0] >= .5) L.push(`영업 중인 ${T[old[1]].name}의 ${(old[0] * 100).toFixed(0)}%가 인허가 20년 이상입니다(${fmt(old[2])}곳 중). 노후 숙박 리모델링·전환 정책의 대상입니다.`);
      // 전국: 인구감소지역(관심지역 포함)에 있는 영업 숙소 비중과 외지인 방문자 연인원 100만 명당 숙소
      const at = areaTable(), dv = [[0, 0], [0, 0]]; let all = 0;
      S.forEach((sd, si) => sd.sgg.forEach((_, gi) => { const x = at[si + ':' + gi]; if (!x) return; const n = x.a.reduce((p, q) => p + q, 0), d = (sd.decl || [])[gi] ? 1 : 0, v = (sd.visg || [])[gi];
        all += n; dv[d][0] += n; if (v && v[0]) dv[d][1] += v[0]; }));
      if (all && dv[1][1] && dv[0][1]) { const a = dv[1][0] / (dv[1][1] / 1e6), b = dv[0][0] / (dv[0][1] / 1e6);
        L.push(`영업 숙소의 ${(dv[1][0] / all * 100).toFixed(0)}%가 인구감소·관심지역에 있고, 외지인 방문자 연인원 100만 명당 숙소는 ${a.toFixed(1)}곳으로 그 밖 지역(${b.toFixed(1)}곳)의 ${(a / b).toFixed(1)}배입니다.`); }
    }
    if (hiP('tpi')) L.push(`주민 1천 명당 하루 외지인 방문자가 ${me.tpi.toFixed(1)}명으로 주민 대비 관광객 부담이 큰 편입니다(${top('tpi')}).`);
    if (hiP('fshare')) L.push(`외국인 방문자 비중이 ${F.fshare(me.fshare)}로 높습니다.`);
    if (loP('fdens') && me.fshare != null && P.fshare != null && P.fshare >= .5) L.push(`외국인 방문자에 비해 숙소가 적은 편입니다(외국인 방문자 연인원 100만 명당 ${F.fdens(me.fdens)}, ${peerName} 하위 ${Math.max(1, Math.round(P.fdens * 100))}%).`);
    $('sum-text').innerHTML = L.map(x => `<li>${esc(x)}</li>`).join('');
    $('sum-table').innerHTML = '<thead><tr><th style="text-align:left">영역</th><th>지표</th><th>신뢰 수준</th><th>값</th><th>' + (peerLevel ? esc(peerName) + ' 중 백분위' : '백분위') + '</th><th>' + (peerLevel ? esc(peerName) + ' 중위' : '중위') + '</th><th>전국 전체</th><th style="text-align:left">무슨 뜻인가요</th><th style="text-align:left">정책에 쓰는 법</th><th style="text-align:left">해석할 때 주의</th><th style="text-align:left">산식</th><th style="text-align:left">단위 · 갱신 · 공간</th><th style="text-align:left">근거</th></tr></thead><tbody>'
      + OV.map(([k, nm, f, formula, src]) => `<tr><td style="text-align:left">${esc(OV_META[k].area)}</td><td>${esc(nm)}</td><td title="${esc(IND.tiers[OV_META[k].tier] || '')}">${esc(OV_META[k].tier)}</td><td>${me[k] == null ? '-' : f(me[k])}</td><td>${P[k] == null ? '-' : Math.round(P[k] * 100)}</td><td>${median(k) == null ? '-' : f(median(k))}</td><td>${(natP || me)[k] == null ? '-' : f((natP || me)[k])}</td><td style="text-align:left;white-space:normal;min-width:240px">${esc(OV_EASY[k] || '')}</td><td style="text-align:left;white-space:normal;min-width:220px">${esc(OV_META[k].use || '')}</td><td style="text-align:left;white-space:normal;min-width:200px;color:var(--muted)">${esc(OV_META[k].limit || '')}</td><td style="text-align:left;white-space:normal">${esc(formula)}</td><td style="text-align:left;white-space:normal;color:var(--muted)">${esc([OV_META[k].unit, OV_META[k].freq, OV_META[k].level].filter(Boolean).join(' · '))}</td><td style="text-align:left;white-space:normal;color:var(--muted)">${esc(src)}</td></tr>`).join('') + '</tbody>';
    $('sum-note').textContent = '백분위는 비교 대상 중 이 값보다 작은 곳의 비율입니다(같은 값은 절반만 셈, 100에 가까울수록 값이 큼). 중위는 비교 대상을 값 순으로 세웠을 때 한가운데 값으로, 막대의 가운데 눈금입니다. 전국 전체는 전국을 한 지역으로 보고 계산한 값입니다(시군구마다 크기가 달라 중위와 다를 수 있음). 값이 크다고 좋은 것은 아니며, 정책 목적에 따라 해석하세요. '
      + '인구 기반 지표는 행정안전부 행정동별 주민등록 인구(월말, 거주불명자·재외국민 포함)로 계산합니다. '
      + '신뢰 수준: ' + Object.entries(IND.tiers).map(([k, v]) => `${k} = ${v}`).join(', ') + '.';
    csvSet('sum-table', ['지역', '영역', '지표', '신뢰 수준', '값', '백분위', `${peerLevel ? peerName + ' ' : ''}중위`, '전국 전체', '설명', '정책에 쓰는 법', '해석할 때 주의', '산식', '단위', '갱신 주기', '공간 단위', '근거'], OV.map(([k, nm, , formula, src]) => [regLabel(r), OV_META[k].area, nm, OV_META[k].tier, me[k] == null ? '' : +me[k].toFixed(4), P[k] == null ? '' : Math.round(P[k] * 100),
      median(k) == null ? '' : +median(k).toFixed(4), (natP || me)[k] == null ? '' : +(natP || me)[k].toFixed(4), OV_EASY[k] || '', OV_META[k].use || '', OV_META[k].limit || '', formula, OV_META[k].unit || '', OV_META[k].freq || '', OV_META[k].level || '', src]));
  }
  $('sum-print').onclick = () => print();
  // 전체 시군구의 종합 지표를 한 파일로(선택한 업종 기준, 누를 때 계산)
  $('sum-all').onclick = () => {
    const natA = T.map(() => 0), nat = { s0: T.map(() => 0), s1: T.map(() => 0) };
    for (const x of Object.values(areaTable())) x.a.forEach((v, i) => { natA[i] += v; nat.s0[i] += x.s0[i]; nat.s1[i] += x.s1[i]; });
    const rows = S.flatMap((sd, si) => sd.sgg.map((g, gi) => {
      const p = ovStats([`${si}:${gi}`], natA, null, nat), pop = (sd.popg || [])[gi];
      p.k21 = kixAvg({ si, gi }, '21'); p.k2102 = kixAvg({ si, gi }, '2102'); p.k1107 = kixAvg({ si, gi }, '1107');
      p.tfi = pop ? p.n / (pop / 1e3) : null; p.tpi = pop && p.v0 != null ? p.v0 / 365 / (pop / 1e3) : null; p.rtfi = pop && p.rooms != null ? p.rooms / (pop / 1e3) : null;
      return [sd.name, g, ['', '인구감소지역', '인구감소관심지역'][(sd.decl || [])[gi] || 0], p.n, p.v0 ?? '', p.v1 ?? '', pop || '', ...OV.map(([k]) => p[k] == null ? '' : +p[k].toFixed(4))];
    }));
    const head = ['시도', '시군구', '인구감소지역', '영업 숙소', '연간 외지인 방문자 연인원', '연간 외국인 방문자 연인원', '주민등록인구', ...OV.map(([, nm]) => nm)];
    const cell = v => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + [head, ...rows].map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `종합_지표_전체_시군구${state.types.size < T.length ? '_선택업종' : ''}.csv`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  let peerMode = 'all';  // 종합·리포트의 비교 대상: 'all' 전국 시군구 / 'decl' 인구감소지역(92곳)끼리 / 'type' 같은 유형끼리
  $('peer-seg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { peerMode = b.dataset.v; renderOverview(); } });
  $('sum-more').onclick = () => { const all = $('sum-grid').classList.toggle('all'); $('sum-more').textContent = all ? '접기' : `지표 더 보기 (${$('sum-grid').children.length - 4}개)`; };
  // 인쇄할 때는 지표 카드와 정의 표를 모두 펼침
  let printState = null;
  addEventListener('beforeprint', () => { printState = [$('sum-grid').classList.contains('all'), $('sum-def').open]; $('sum-grid').classList.add('all'); $('sum-def').open = true; });
  addEventListener('afterprint', () => { if (!printState) return; $('sum-grid').classList.toggle('all', printState[0]); $('sum-def').open = printState[1]; });

  /* ---------- 관광수요지수 세부 지표 (한국관광데이터랩, build.py → kto_index.json) ---------- */
  let kix = null;
  // 데이터랩 지수가 이 달부터 지역 간 차이를 잃은 지표(2026.03: 시군구 표준편차 숙박업 소비액 14.8→1.9, 식음료 소비액 15.0→0.2,
  // 둘을 포함하는 관광서비스 수요 10.7→6.8). 원자료는 그대로 두고 화면에서는 그 달부터 비워 평균·전년 비교에서 뺌
  const KIX_BREAK = { '1107': '202603', '1106': '202603', '11': '202603' };
  const kixBreakNote = () => ` 숙박업 소비액·식음료 소비액·관광서비스 수요는 ${Object.values(KIX_BREAK)[0].slice(0, 4)}.${Object.values(KIX_BREAK)[0].slice(4)}부터 데이터랩 지수의 지역 간 차이가 사라져(산식 변경이나 원자료 오류로 보임) 그 전 달까지만 씁니다.`;
  function kixApplyBreak(d) {
    for (const [c, m] of Object.entries(KIX_BREAK)) {
      const j = d.ix.findIndex(x => x[0] === c), i0 = d.months.findIndex(x => x >= m);
      if (j < 0 || i0 < 0) continue;
      for (const v of Object.values(d.v)) for (let i = i0; i < d.months.length; i++) v[j][i] = null;
    }
    return d;
  }
  // 카드·표에 보이는 지표 (나머지는 CSV). 관광 소비 강도 세부 지표(22xx)는 자료가 들어온 뒤에만 보임
  const KIX_BASE = ['21', '2102', '2103', '2104', '2105', '22', '2201', '2202', '2203', '31', '33'];
  let KIX_SHOW = KIX_BASE;
  function renderKix() {
    $('kix-sec').hidden = !kix || !kix.months.length;
    if (!kix || !kix.months.length) return;
    const M = kix.months, n = M.length, ym = k => `${k.slice(0, 4)}.${k.slice(4)}`, ixi = c => kix.ix.findIndex(x => x[0] === c);
    KIX_SHOW = KIX_BASE.filter(c => ixi(c) >= 0 && Object.values(kix.v).some(v => v[ixi(c)].some(x => x != null)));
    const keyOf = r => r.si < 0 ? null : r.gi >= 0 ? `${r.si}:${r.gi}` : String(r.si);
    const cur = U ? null : curReg(), ck = cur && cur.grp == null ? keyOf(cur) : null, row = k => k && kix.v[k];
    // 가장 최근 달: 고른 지역에 값이 있는 마지막 달 (없으면 전체의 마지막 달)
    const lastOf = v => { for (let i = n - 1; i >= 0; i--) if (v && v[0][i] != null) return i; return n - 1; };
    const li = lastOf(row(ck)), yo = M.indexOf(String(+M[li] - 100));  // 작년 같은 달
    const chg = (v, i) => v && v[i] != null && yo >= 0 && v[yo] != null ? v[i] - v[yo] : null;
    const sign = d => d == null ? '' : ` (전년 동월 ${d >= 0 ? '+' : ''}${d.toFixed(1)})`;
    const vr = row(ck);
    // 관광 소비 강도 세부 지표(22xx)는 같은 단위(광역끼리 또는 전국 시군구끼리) 안 순위와 월별 추세선을 덧붙임
    const rankOf = (j, k) => { const sgg = k.includes(':'), xs = Object.entries(kix.v).filter(([kk]) => kk.includes(':') === sgg).map(([, v]) => v[j][li]).filter(x => x != null);
      const me = kix.v[k][j][li]; return me == null ? '' : ` · ${sgg ? '전국 시군구' : '광역'} ${xs.length}곳 중 ${xs.filter(x => x > me).length + 1}위`; };
    $('kix-kpis').innerHTML = vr ? KIX_SHOW.map(c => { const j = ixi(c), v = vr[j], sub = c.length === 4 && c.startsWith('22'), tr = v.filter(x => x != null);
      return `<div class="kpi"><b>${v[li] == null ? '-' : v[li].toFixed(1)}</b><span>${esc(kix.ix[j][1])}${sign(chg(v, li))}${sub ? rankOf(j, ck) : ''}</span>${sub && tr.length > 1 ? spark(tr, Math.min(...tr) - 5) : ''}</div>`; }).join('') : '';
    $('kix-sub').textContent = `${ck ? regionName() : '광역'} · ${ym(M[li])} 기준. 숙박 비중과 1·2·3박 방문자는 숙박 수요와 직접 이어지는 지표입니다.`;
    // 표: 전국이면 광역, 광역·기초를 골랐으면 그 광역의 시군구, 합쳐 보기면 그 지역들
    let rows;
    if (U) rows = U.regs.map(r => [regLabel(r), keyOf(r)]);
    else if (!cur || cur.si < 0) rows = S.map((sd, si) => [sd.name, String(si)]);
    else rows = S[cur.si].sgg.map((g, gi) => [g, `${cur.si}:${gi}`]);
    rows = rows.filter(([, k]) => row(k));
    if ([ck, ...rows.map(x => x[1])].some(k => k && kix.approx && kix.approx.includes(k)))
      $('kix-sub').textContent += ' *표시한 시는 관광수요지수가 일반구별로만 제공돼 일반구 값의 단순 평균(근사)으로 보여 줍니다.';
    const cols = KIX_SHOW.map(ixi), val = (k, j) => (row(k) || [])[j]?.[li];
    const range = cols.map(j => { const xs = rows.map(([, k]) => val(k, j)).filter(x => x != null); return [Math.min(...xs), Math.max(...xs)]; });
    const heat = (x, [a, b]) => x == null || b <= a ? '' : `style="background:color-mix(in srgb,var(--c0) ${Math.round(6 + (x - a) / (b - a) * 56)}%,transparent)"`;
    $('kix-title').textContent = `${U ? '선택 지역' : !cur || cur.si < 0 ? '광역' : S[cur.si].name + ' 시군구'}별 지표 · ${ym(M[li])}`;
    $('kix-table').innerHTML = `<thead><tr><th>지역</th>${cols.map(j => `<th>${esc(kix.ix[j][1])}</th>`).join('')}</tr></thead><tbody>`
      + rows.map(([nm, k]) => `<tr${k === ck ? ' class="sum"' : ''}><td>${esc(nm)}${kix.approx && kix.approx.includes(k) ? '*' : ''}</td>${cols.map((j, c) => { const x = val(k, j); return `<td ${heat(x, range[c])}>${x == null ? '·' : x.toFixed(1)}</td>`; }).join('')}</tr>`).join('') + '</tbody>';
    csvSet('kix-table', ['지역', '기준월', ...kix.ix.map(x => x[1])], rows.flatMap(([nm, k]) => M.map((m, i) => [nm, m, ...kix.ix.map((_, j) => row(k)[j][i] ?? '')])));
  }
  /* ---------- 숙박 수요 신호: 관광 자원 수요의 숙박업 소비액·숙박 검색량 (kto_index.json) ---------- */
  const LD = ['1107', '1110', '11', '12'];
  function renderLodem() {
    const ixi = c => kix ? kix.ix.findIndex(x => x[0] === c) : -1;
    const ok = kix && kix.months.length && Object.values(kix.v).some(v => v[ixi('1107')] && v[ixi('1107')].some(x => x != null));
    $('lodem-sec').hidden = !ok; if (!ok) return;
    const M = kix.months, n = M.length, ym = k => `${k.slice(0, 4)}.${k.slice(4)}`, J = LD.map(ixi);
    const keyOf = r => r.si < 0 ? null : r.gi >= 0 ? `${r.si}:${r.gi}` : String(r.si);
    const cur = U ? null : curReg(), ck = cur && cur.grp == null ? keyOf(cur) : null, row = k => k && kix.v[k];
    let li = n - 1; const vr0 = row(ck), vr = vr0 && [J[0], J[1]].some(j => vr0[j] && vr0[j].some(x => x != null)) ? vr0 : null;  // 월별 값이 하나도 없으면(예: 통합 전 달만 있는 전남광주 광역) 없는 것으로
    if (vr) while (li > 0 && vr[J[0]][li] == null) li--;
    const yo = M.indexOf(String(+M[li] - 100));
    const yoy = (v, i) => v && v[i] != null && yo >= 0 && v[yo] != null && v[yo] ? (v[i] / v[yo] - 1) * 100 : null;
    const pc = d => d == null ? '' : `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(0)}%`;
    $('lodem-kpis').hidden = !vr;
    $('lodem-kpis').innerHTML = vr ? J.map(j => { const v = vr[j], d = yoy(v, li);
      return `<div class="kpi"><b>${v[li] == null ? '-' : v[li].toFixed(1)}</b><span>${esc(kix.ix[j][1])}${d == null ? '' : ` (전년 동월 ${pc(d)})`}</span></div>`; }).join('') : '';
    $('lodem-sub').textContent = vr ? `${regionName()} · ${ym(M[li])} 기준.${li < n - 1 ? (M[li + 1] >= KIX_BREAK['1107'] ? kixBreakNote() : ` 이 지역 값은 ${ym(M[li])}까지만 있습니다(데이터랩이 2026년 6월부터 광역 숙박업 소비액·숙박 검색량을 내지 않음).`) : ''} 숙소 수(공급)와 함께 보면 수요에 비해 숙소가 많은지 적은지 가늠할 수 있습니다.`
      : vr0 ? `이 지역은 숙박업 소비액·숙박 검색량의 월별 값이 아직 없습니다${!U && cur && cur.gi < 0 && S[cur.si].name === '전남광주통합특별시' ? '(통합 전 달은 광주·전남이 따로 집계돼 광역 값으로 합칠 수 없음, 시군구를 고르면 나옵니다)' : ''}. 아래 표는 지역별 최근 달 값입니다.`
      : '광역이나 기초를 고르면 그 지역의 월별 추이가 나옵니다. 아래 표는 광역별 최근 달 값입니다.';
    // 월별 추이: 숙박업 소비액(파랑)·숙박 검색량(주황)
    $('lodem-chart-card').hidden = !vr;
    if (vr) {
      const W = 900, H = 220, L = 44, R = 10, Tp = 12, B = 24, iw = W - L - R, ih = H - Tp - B, lines = [[J[0], 'var(--c0)'], [J[1], 'var(--c1)']];
      const xs = lines.flatMap(([j]) => vr[j].filter(x => x != null)), lo = Math.floor(Math.min(...xs) / 10) * 10, hi = Math.ceil(Math.max(...xs) / 10) * 10 || lo + 10;
      const X = i => L + (n > 1 ? i / (n - 1) : .5) * iw, Y = v => Tp + ih - (v - lo) / (hi - lo || 1) * ih;
      let g = '';
      for (const v of [lo, (lo + hi) / 2, hi]) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${v.toFixed(0)}</text>`;
      M.forEach((m, i) => { if (i % 2 === (n - 1) % 2) g += `<text x="${X(i)}" y="${H - 6}" text-anchor="middle">${m.slice(2, 4)}.${m.slice(4)}</text>`; });
      for (const [j, c] of lines) {
        const pts = vr[j].map((v, i) => v == null ? null : `${X(i)},${Y(v)}`).filter(Boolean).join(' ');
        g += `<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="2.5"/>` + vr[j].map((v, i) => v == null ? '' : `<circle cx="${X(i)}" cy="${Y(v)}" r="3" fill="${c}"/>`).join('');
      }
      // 마우스를 올린 달의 두 지표 값(전년 동월 대비)
      const cw = n > 1 ? iw / (n - 1) : iw;
      M.forEach((_, i) => { g += `<rect data-i="${i}" x="${X(i) - cw / 2}" y="${Tp}" width="${cw}" height="${ih}" fill="transparent"/>`; });
      $('lodem-chart').innerHTML = g;
      const yoyAt = (v, i) => { const p = M.indexOf(String(+M[i] - 100)); return p >= 0 && v[i] != null && v[p] ? (v[i] / v[p] - 1) * 100 : null; };
      attachTip($('lodem-chart'), $('lodem-tip'), i => `<b>${ym(M[i])}</b><br>` + lines.map(([j, c]) => { const v = vr[j][i], d = yoyAt(vr[j], i);
        return `<span class="sw" style="background:${c}"></span>${esc(kix.ix[j][1])} ${v == null ? '-' : v.toFixed(1)}${d == null ? '' : ` <small>(전년 동월 ${pc(d)})</small>`}`; }).join('<br>'));
      $('lodem-chart-title').textContent = `${regionName()} 월별 숙박 수요 지수`;
      $('lodem-legend').innerHTML = lines.map(([j, c]) => `<span><i style="background:${c}"></i>${esc(kix.ix[j][1])}</span>`).join('');
    }
    // 표: 전국이면 광역, 광역·기초를 골랐으면 그 광역의 시군구 (+ 영업 숙소 수)
    let rows;
    if (U) rows = U.regs.map(r => [regLabel(r), keyOf(r), r]);
    else if (!cur || cur.si < 0) rows = S.map((sd, si) => [sd.name, String(si), { si, gi: -1 }]);
    else rows = S[cur.si].sgg.map((g, gi) => [g, `${cur.si}:${gi}`, { si: cur.si, gi }]);
    rows = rows.filter(([, k]) => row(k) && row(k)[J[0]].some(x => x != null));
    const at = areaTable(), nOf = r => (r.gi >= 0 ? [r.gi] : S[r.si].sgg.map((_, gi) => gi)).reduce((s, gi) => { const x = at[r.si + ':' + gi]; return s + (x ? x.a.reduce((p, q) => p + q, 0) : 0); }, 0);
    const val = (k, j) => (row(k) || [])[j]?.[li];
    const range = [0, 1].map(c => { const v = rows.map(([, k]) => val(k, J[c])).filter(x => x != null); return [Math.min(...v), Math.max(...v)]; });
    const heat = (x, [a, b]) => x == null || b <= a ? '' : `style="background:color-mix(in srgb,var(--c0) ${Math.round(6 + (x - a) / (b - a) * 56)}%,transparent)"`;
    $('lodem-title').textContent = `${U ? '선택 지역' : !cur || cur.si < 0 ? '광역' : S[cur.si].name + ' 시군구'}별 숙박 수요와 숙소 · ${ym(M[li])}`;
    $('lodem-table').innerHTML = '<thead><tr><th>지역</th><th>숙박업 소비액</th><th>전년 동월</th><th>숙박 검색량</th><th>전년 동월</th><th>영업 숙소</th></tr></thead><tbody>'
      + rows.map(([nm, k, r]) => `<tr${k === ck ? ' class="sum"' : ''}><td>${esc(nm)}${kix.approx && kix.approx.includes(k) ? '*' : ''}</td>${[0, 1].map(c => { const x = val(k, J[c]);
        return `<td ${heat(x, range[c])}>${x == null ? '·' : x.toFixed(1)}</td><td>${pc(yoy(row(k)[J[c]], li)) || '·'}</td>`; }).join('')}<td>${fmt(nOf(r))}</td></tr>`).join('') + '</tbody>';
    csvSet('lodem-table', ['지역', '기준월', ...LD.map(c => kix.ix[ixi(c)][1]), '영업 숙소(현재)'], rows.flatMap(([nm, k, r]) => M.map((m, i) => [nm, m, ...J.map(j => row(k)[j][i] ?? ''), nOf(r)])));
  }
  // 맛집 레이어 아래: 고른 지역의 미식여행 SNS 언급량·식음료 소비액 지수(관광 자원 수요, 최근 달·전년 동월 대비)
  function renderFoodDem() {
    const el = $('food-dem'), j = ['1103', '1106'].map(c => kix ? kix.ix.findIndex(x => x[0] === c) : -1);
    const cur = U ? null : curReg(), k = cur && cur.si >= 0 && cur.grp == null ? (cur.gi >= 0 ? `${cur.si}:${cur.gi}` : String(cur.si)) : null, v = k && kix && kix.v[k];
    if (!v || j.some(x => x < 0) || !v[j[0]].some(x => x != null)) { el.hidden = true; return; }
    const M = kix.months; let li = M.length - 1; while (li > 0 && v[j[0]][li] == null) li--;
    const yo = M.indexOf(String(+M[li] - 100));
    const one = x => { const a = v[x][li], b = yo >= 0 ? v[x][yo] : null;
      return `${esc(kix.ix[x][1])} <b>${a == null ? '-' : a.toFixed(1)}</b>${a != null && b ? ` (전년 동월 ${a >= b ? '+' : '−'}${Math.abs((a / b - 1) * 100).toFixed(0)}%)` : ''}`; };
    el.innerHTML = `${esc(regionName())} 미식 수요 · ${M[li].slice(0, 4)}.${M[li].slice(4)}: ${one(j[0])}, ${one(j[1])}. 한국관광공사 관광수요지수(상대 지수).${v[j[1]][li] == null && M[li] >= KIX_BREAK['1106'] ? esc(kixBreakNote()) : ''}`;
    el.hidden = false;
  }
  /* ---------- 미식: 식음료 소비 vs 숙박업 소비(관광 자원 수요, 시군구 백분위) ---------- */
  let fdPeer = 'all';
  function renderFood() {
    const ok = kix && kix.ix.some(x => x[0] === '1106');
    $('food-sec').hidden = !ok; if (!ok) return;
    const cur = U ? null : curReg(), avg = (si, gi, c) => kixAvg({ si, gi }, c);
    // 비교 대상 시군구: 전국 / 서울 제외 / 고른 광역 안
    const seoul = S.findIndex(sd => sd.name === '서울특별시');
    let all = S.flatMap((sd, si) => sd.sgg.map((_, gi) => ({ si, gi })));
    if (fdPeer === 'noseoul') all = all.filter(r => r.si !== seoul);
    if (fdPeer === 'sido' && cur && cur.si >= 0) all = all.filter(r => r.si === cur.si);
    const at = areaTable(), live = r => { const x = at[r.si + ':' + r.gi]; return x ? x.a.reduce((p, q) => p + q, 0) : 0; };
    const pts = all.map(r => ({ ...r, f: avg(r.si, r.gi, '1106'), l: avg(r.si, r.gi, '1107'), sns: avg(r.si, r.gi, '1103') })).filter(p => p.f != null && p.l != null);
    const rank = key => { const xs = pts.map(p => p[key]).sort((a, b) => a - b);
      pts.forEach(p => { const lo = xs.filter(x => x < p[key]).length, eq = xs.filter(x => x === p[key]).length; p[key + 'p'] = (lo + eq / 2) / xs.length * 100; }); };
    rank('f'); rank('l');
    const isSel = p => cur && cur.si === p.si && (cur.gi < 0 && cur.grp == null || cur.gi === p.gi || (gisOf(cur) || []).includes(p.gi));
    document.querySelectorAll('#fd-peer button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === fdPeer)));
    $('fd-peer').querySelector('[data-v="sido"]').disabled = !(cur && cur.si >= 0);
    const peerName = fdPeer === 'noseoul' ? '서울 제외 시군구' : fdPeer === 'sido' && cur && cur.si >= 0 ? S[cur.si].name + ' 시군구' : '전국 시군구';
    $('fd-sub').textContent = `${peerName} ${pts.length}곳 · 관광수요지수 값이 있는 마지막 12개월 평균 · ${regionName()}${cur && cur.si >= 0 ? ' 강조' : ''} ·${kixBreakNote()}`;
    // 지표 카드: 고른 지역(시군구면 비교 대상 안 백분위도)
    const me = cur && cur.si >= 0 && cur.grp == null ? (cur.gi >= 0 ? pts.find(p => p.si === cur.si && p.gi === cur.gi) : null) : null;
    const reg = cur && cur.si >= 0 && cur.grp == null ? { f: avg(cur.si, cur.gi, '1106'), l: avg(cur.si, cur.gi, '1107'), sns: avg(cur.si, cur.gi, '1103') } : null;
    const fc = (cur && cur.si >= 0 ? (gisOf(cur) || S[cur.si].sgg.map((_, gi) => gi)).map(gi => (S[cur.si].food || [])[gi] || [0, 0]) : S.flatMap(sd => sd.food || [])).reduce((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0]);
    const topP = v => v >= 50 ? `상위 ${Math.max(1, Math.round(100 - v))}%` : `하위 ${Math.max(1, Math.round(v))}%`;
    $('fd-kpis').innerHTML = [
      [reg && reg.f != null ? reg.f.toFixed(1) : '-', `식음료 소비액 지수${me ? ` (${topP(me.fp)})` : ''}`],
      [reg && reg.l != null ? reg.l.toFixed(1) : '-', `숙박업 소비액 지수${me ? ` (${topP(me.lp)})` : ''}`],
      [reg && reg.sns != null ? reg.sns.toFixed(1) : '-', '미식여행 SNS 언급량 지수'],
      [`${fmt(fc[0])} · ${fmt(fc[1])}`, `모범음식점 · 백년가게 (${regionName()})`],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${k[1]}</span></div>`).join('');
    // 산점도(백분위): 50선으로 4분면
    const W = 900, H = 460, L = 56, R = 16, Tp = 30, B = 40, iw = W - L - R, ih = H - Tp - B, X = v => L + v / 100 * iw, Y = v => Tp + ih - v / 100 * ih;
    let g = '';
    for (const v of [0, 25, 50, 75, 100]) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${v}</text><text x="${X(v)}" y="${H - 22}" text-anchor="middle">${v}</text>`;
    g += `<line x1="${X(50)}" x2="${X(50)}" y1="${Tp}" y2="${Tp + ih}" stroke="var(--muted)" stroke-dasharray="4 4"/><line x1="${L}" x2="${W - R}" y1="${Y(50)}" y2="${Y(50)}" stroke="var(--muted)" stroke-dasharray="4 4"/>`;
    const q = (x, y, t, a) => `<text x="${X(x)}" y="${Y(y)}" text-anchor="${a}" style="font-size:12px;font-weight:700;fill:var(--muted)">${t}</text>`;
    g += q(98, 96, '먹고 자는 곳', 'end') + q(98, 4, '먹고 가는 곳(당일 미식)', 'end') + q(2, 96, '숙박 중심', 'start') + q(2, 4, '둘 다 낮음', 'start');
    g += `<text x="${L + iw / 2}" y="${H - 4}" text-anchor="middle">식음료 소비액 백분위 →</text><text x="${L - 40}" y="12" text-anchor="start">↑ 숙박업 소비액 백분위</text>`;
    pts.forEach((p, i) => { if (!isSel(p)) g += `<circle data-i="${i}" cx="${X(p.fp)}" cy="${Y(p.lp)}" r="4" fill="var(--c0)" opacity=".35"/>`; });
    pts.forEach((p, i) => { if (isSel(p)) g += `<circle data-i="${i}" cx="${X(p.fp)}" cy="${Y(p.lp)}" r="6.5" fill="var(--c1)" stroke="#fff" stroke-width="1.5"/><text x="${X(p.fp) + 9}" y="${Y(p.lp) + 4}" style="font-size:12px;font-weight:700;fill:var(--fg)">${esc(S[p.si].sgg[p.gi])}</text>`; });
    $('fd-chart').innerHTML = g;
    const svg = $('fd-chart'), tip = $('fd-tip'), wrap = svg.parentElement;
    svg.onmousemove = e => { const c = e.target.closest('circle[data-i]'); if (!c) { tip.hidden = true; return; } const p = pts[+c.dataset.i];
      tip.innerHTML = `<b>${esc(regLabel(p))}</b><br>식음료 소비 ${p.f.toFixed(1)} (백분위 ${p.fp.toFixed(0)})<br>숙박업 소비 ${p.l.toFixed(1)} (백분위 ${p.lp.toFixed(0)})${p.sns != null ? `<br>미식 SNS ${p.sns.toFixed(1)}` : ''}`; tip.hidden = false;
      const b = wrap.getBoundingClientRect(); tip.style.left = Math.min(e.clientX - b.left + 14, b.width - tip.offsetWidth - 4) + wrap.scrollLeft + 'px'; tip.style.top = Math.max(0, Math.min(e.clientY - b.top + 10, b.height - tip.offsetHeight - 4)) + 'px'; };
    svg.onmouseleave = () => { tip.hidden = true; };
    svg.onclick = async e => { const c = e.target.closest('circle[data-i]'); if (!c) return; const p = pts[+c.dataset.i]; if (state.sido !== p.si) await setSido(p.si); setSgg(p.gi); };
    // 표: 먹고 가는 정도(식음료 백분위 − 숙박 백분위) 큰 순
    const rows = pts.map(p => ({ ...p, d: p.fp - p.lp, food: (S[p.si].food || [])[p.gi] || [0, 0], n: live(p) })).sort((a, b) => b.d - a.d);
    $('fd-title').textContent = `${peerName}: 먹고 가는 정도 큰 순`;
    $('fd-table').innerHTML = '<thead><tr><th>지역</th><th>식음료 소비</th><th>백분위</th><th>숙박업 소비</th><th>백분위</th><th>차이</th><th>미식 SNS</th><th>모범음식점</th><th>백년가게</th><th>영업 숙소</th></tr></thead><tbody>'
      + rows.map(p => `<tr${isSel(p) ? ' class="sum"' : ''}><td>${esc(regLabel(p))}</td><td>${p.f.toFixed(1)}</td><td>${p.fp.toFixed(0)}</td><td>${p.l.toFixed(1)}</td><td>${p.lp.toFixed(0)}</td><td style="color:${p.d > 25 ? 'var(--c1)' : ''}">${p.d >= 0 ? '+' : '−'}${Math.abs(p.d).toFixed(0)}</td><td>${p.sns == null ? '·' : p.sns.toFixed(1)}</td><td>${fmt(p.food[0])}</td><td>${fmt(p.food[1])}</td><td>${fmt(p.n)}</td></tr>`).join('') + '</tbody>';
    csvSet('fd-table', ['지역', '식음료 소비액 지수(12개월 평균)', '식음료 백분위', '숙박업 소비액 지수(12개월 평균)', '숙박 백분위', '차이(백분위p)', '미식여행 SNS 언급량 지수', '모범음식점', '백년가게', '영업 숙소'],
      rows.map(p => [regLabel(p), +p.f.toFixed(2), +p.fp.toFixed(1), +p.l.toFixed(2), +p.lp.toFixed(1), +p.d.toFixed(1), p.sns == null ? '' : +p.sns.toFixed(2), p.food[0], p.food[1], p.n]));
  }
  $('fd-peer').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !b.disabled) { fdPeer = b.dataset.v; renderFood(); } });
  // 일반구로만 제공되는 시(수원·고양 등)는 일반구 값의 단순 평균(build.py)
  const kixApprox = r => !!(kix && kix.approx && r && r.si >= 0 && r.gi >= 0 && kix.approx.includes(`${r.si}:${r.gi}`));
  // 지역 하나(광역 또는 기초)의 최근 12개월 평균 지수. 최근 달이 비어 있으면(데이터랩이 2026.06부터 광역 숙박업 소비액·
  // 숙박 검색량을 내지 않음) 값이 있는 마지막 12개월로 평균해, 몇 달만 남아 계절이 치우치지 않게 함
  function kixAvg(r, code) {
    if (!kix || r.si < 0 || r.grp != null) return null;
    const v = kix.v[r.gi >= 0 ? `${r.si}:${r.gi}` : String(r.si)], j = kix.ix.findIndex(x => x[0] === code);
    const xs = v && j >= 0 ? v[j].filter(x => x != null).slice(-12) : [];
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  }
  getJSON('data/kto_index.json', null).then(d => { kix = d && kixApplyBreak(d); renderType(); renderMatrix(); renderKix(); renderLodem(); renderFoodDem(); renderFood(); renderCompare(); renderOverview(); });

  /* ---------- 인천공항 국가별 여객 (노선 기준, build.py → icn.json) ---------- */
  let icn = null, icnPer = 'm';
  function renderIcn() {
    $('icn-sec').hidden = !icn;
    if (!icn) return;
    const { months, arr, dep, top } = icn, n = months.length, sum = (v, a, b) => v.slice(Math.max(0, a), b).reduce((p, q) => p + q, 0);
    const ym = k => `${k.slice(0, 4)}.${k.slice(4)}`, yoy = (a, b) => b ? (a >= b ? '+' : '') + ((a / b - 1) * 100).toFixed(1) + '%' : '-';
    const man = v => fmt(Math.round(v / 1e4)) + '만', a12 = sum(arr, n - 12, n), p12 = sum(arr, n - 24, n - 12);
    $('icn-kpis').innerHTML = [
      [man(a12), `도착 여객 · 최근 12개월 (${ym(months[Math.max(0, n - 12)])}~${ym(months[n - 1])})`],
      [yoy(a12, p12), '직전 12개월 대비'],
      [man(arr[n - 1]), `${ym(months[n - 1])} 도착 (전년 동월 ${yoy(arr[n - 1], arr[n - 13])})`],
      [man(sum(dep, n - 12, n)), '출발 여객 · 최근 12개월'],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${k[1]}</span></div>`).join('');
    const P = perAgg(months, [arr, dep], icnPer);
    document.querySelectorAll('#icn-per button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === icnPer)));
    $('icn-title').textContent = PER_NAME[icnPer] + ' 인천공항 여객' + (P.partial[P.partial.length - 1] ? ' (* 진행 중)' : '');
    lineChart($('icn'), $('icn-tip'), P.labels, [{ name: '도착', color: 'var(--c0)', vals: P.vals[0] }, { name: '출발', color: 'var(--c1)', vals: P.vals[1] }],
      { div: 1e4, partial: P.partial, unit: v => !v ? '0' : fmt(Math.round(v / 1e4)) + '만', tip: v => fmt(v) + '명' });
    // CSV: 차트와 같은 기간 단위로 도착·출발과 국가(노선)별 도착
    const PT = perAgg(months, [arr, dep, ...top.map(t => t.arr)], icnPer);
    csvSet('icn', ['기간', '도착', '출발', ...top.map(t => `${t.name} 도착`), '진행 중'], PT.labels.map((l, i) => [l, ...PT.vals.map(v => v[i]), PT.partial[i] ? 'Y' : '']));
    const rows = top.map(t => ({ name: t.name, region: t.region, v: sum(t.arr, n - 12, n), p: sum(t.arr, n - 24, n - 12) }));
    $('icn-top').innerHTML = rowsHTML(rows.map(r => ({ name: `${r.name} (${r.region})`, value: r.v, label: man(r.v), extra: `${pc1(r.v / a12)} · ${yoy(r.v, r.p)}` })), {});
    csvSet('icn-top', ['국가(노선)', '지역', '최근 12개월 도착', '직전 12개월 도착', '증감률(%)', '비중(%)'],
      rows.map(r => [r.name, r.region, r.v, r.p, r.p ? ((r.v / r.p - 1) * 100).toFixed(2) : '', (r.v / a12 * 100).toFixed(2)]));
  }
  $('icn-per').addEventListener('click', e => { const x = e.target.closest('button'); if (x) { icnPer = x.dataset.v; renderIcn(); } });
  getJSON('data/icn.json', null).then(d => { icn = d; renderIcn(); });

  /* ---------- 공항별 여객 (한국공항공사, 연간, build.py → kac.json) ---------- */
  let kac = null;
  function renderKac() {
    $('kac-sec').hidden = !kac || !kac.airports.length;
    if (!kac || !kac.airports.length) return;
    // 공개 표마다 담긴 기간이 달라(연중 공개분은 그해 일부) 연도끼리 비교하지 않고 최신 해만 보여줌. null = 원자료 누락
    const Y = kac.years, n = Y.length, src = kac.src || [], tot = a => a.dom[n - 1] == null || a.intl[n - 1] == null ? null : a.dom[n - 1] + a.intl[n - 1];
    const man = v => v >= 1e4 ? fmt(Math.round(v / 1e4)) + '만' : fmt(v);
    const ok = kac.airports.filter(a => tot(a)), gap = kac.airports.filter(a => tot(a) == null).map(a => `${a.name} ${a.dom[n - 1] == null ? '국내선' : '국제선'}`);
    const all = ok.reduce((p, a) => p + tot(a), 0);
    $('kac-title').textContent = `공항별 여객 · ${Y[n - 1]}년 (도착+출발)`;
    $('kac-list').innerHTML = rowsHTML(ok.map(a => ({ name: a.name, value: tot(a), label: man(tot(a)), extra: `국내 ${man(a.dom[n - 1])} · 국제 ${man(a.intl[n - 1])}` })), {});
    $('kac-sub').textContent = `${Y[n - 1]}년 공항 여객 ${man(all)}명${src[n - 1] ? ` (${src[n - 1]} 공개분)` : ''}.`
      + (gap.length ? ` 원자료에 ${Y[n - 1]}년 값이 빠진 공항(${gap.join(', ')})은 목록과 합계에서 뺐습니다.` : '') + ' 지방공항 수요는 그 지역 숙소 수요와 함께 보세요.';
    csvSet('kac-list', ['공항', ...Y.flatMap((y, i) => [`${y} 국내선`, `${y} 국제선`].map(h => src[i] ? `${h} (${src[i]} 공개분)` : h))],
      kac.airports.map(a => [a.name, ...Y.flatMap((_, i) => [a.dom[i] ?? '', a.intl[i] ?? ''])]));
  }
  const kacOf = name => kac && name ? kac.airports.find(a => name.startsWith(a.name)) : null;
  getJSON('data/kac.json', null).then(d => { kac = d; renderKac(); });

  /* ---------- 외지인·외국인 방문자 추이 (지금 고른 지역, 누적 막대 + 외국인 비중) ---------- */
  let dvPer = 'y', dvMode = 'bar';
  function renderDemandVis() {
    if (!visits) { $('dv-sec').hidden = true; return; }
    const regs = U ? U.regs : [curReg()];
    const sum = [visits.q.map(() => null), visits.q.map(() => null)];
    for (const r of regs) { const v = visOf(r); if (v) for (let j = 0; j < 2; j++) v[j].forEach((x, i) => { if (x != null) sum[j][i] = (sum[j][i] || 0) + x; }); }
    const P = visPeriods(dvPer), agg = j => P.idx.map(ii => ii.some(i => sum[j][i] == null) ? null : ii.reduce((a, i) => a + sum[j][i], 0));
    const b = agg(0), c = agg(1), labels = P.keys.map(k => dvPer === 'y' ? k : `${k.slice(2, 4)}.${k.slice(5)}Q`);
    document.querySelectorAll('#dv-per button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === dvPer)));
    document.querySelectorAll('#dv-mode button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === dvMode)));
    $('dv-hint').textContent = dvMode === 'line' ? '외지인 = 왼쪽 축 · 외국인 = 오른쪽 축' : '막대 위 숫자 = 외국인 비중';
    const W = 900, H = 300, L = 64, R = dvMode === 'line' ? 64 : 12, Tp = 22, B = 26, iw = W - L - R, ih = H - Tp - B, n = labels.length, bw = iw / n;
    const mx = Math.max(1, ...b.map((x, i) => (x || 0) + (c[i] || 0))), step = niceStep(mx / 1e4) * 1e4, top = Math.ceil(mx / step) * step;
    const Y = v => Tp + ih - v / top * ih, unit = v => !v ? '0' : v >= 1e8 ? (v / 1e8).toFixed(v % 1e8 ? 1 : 0) + '억' : fmt(Math.round(v / 1e4)) + '만';
    let svg = '';
    const every = Math.ceil(n / 12);
    if (dvMode === 'line') {
      // 선: 외지인(왼쪽 축)과 외국인(오른쪽 축)의 규모 차이가 커서 축을 따로 씁니다
      const scale = vals => { const m = Math.max(1, ...vals.filter(v => v != null)), st = niceStep(m / 1e4) * 1e4; return { st, top: Math.ceil(m / st) * st }; };
      const sb = scale(b), sc = scale(c), X = i => L + i * bw + bw / 2, Yb = v => Tp + ih - v / sb.top * ih, Yc = v => Tp + ih - v / sc.top * ih;
      for (let k = 0; k <= sb.top / sb.st; k++) {
        const y = Tp + ih - k / (sb.top / sb.st) * ih;
        svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/><text x="${L - 8}" y="${y + 4}" text-anchor="end" style="fill:var(--c0)">${unit(sb.st * k)}</text>`;
      }
      for (let v = 0; v <= sc.top; v += sc.st) svg += `<text x="${W - R + 8}" y="${Yc(v) + 4}" style="fill:var(--c1)">${unit(v)}</text>`;
      const line = (vals, Yf, col) => {
        let d = '', dash = '';
        vals.forEach((v, i) => { if (v == null) return; const pt = `${X(i)},${Yf(v)}`, pv = vals[i - 1];
          if (P.partial[i] && pv != null) dash += `M${X(i - 1)},${Yf(pv)}L${pt}`; else d += (pv == null ? 'M' : 'L') + pt; });
        return `<path d="${d}" fill="none" stroke="${col}" stroke-width="2.4"/><path d="${dash}" fill="none" stroke="${col}" stroke-width="2" stroke-dasharray="4 4"/>`
          + vals.map((v, i) => v == null ? '' : `<circle cx="${X(i)}" cy="${Yf(v)}" r="${n > 24 ? 2 : 3.5}" fill="${P.partial[i] ? 'var(--panel)' : col}" stroke="${col}" stroke-width="1.5"/>`).join('');
      };
      svg += line(b, Yb, 'var(--c0)') + line(c, Yc, 'var(--c1)');
      labels.forEach((l, i) => {
        if ((n - 1 - i) % every === 0) svg += `<text x="${X(i)}" y="${H - 8}" text-anchor="middle">${esc(l)}${P.partial[i] ? '*' : ''}</text>`;
        svg += `<rect data-i="${i}" x="${L + i * bw}" y="${Tp}" width="${bw}" height="${ih}" fill="transparent"/>`;
      });
    } else for (let v = 0; v <= top; v += step) svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${unit(v)}</text>`;
    if (dvMode === 'bar') labels.forEach((l, i) => {
      const x = L + i * bw + bw * .15, w = bw * .7, op = P.partial[i] ? .45 : 1;
      if (b[i]) svg += `<rect x="${x}" y="${Y(b[i])}" width="${w}" height="${Tp + ih - Y(b[i])}" fill="var(--c0)" opacity="${op}"/>`;
      if (b[i] && c[i]) svg += `<rect x="${x}" y="${Y(b[i] + c[i])}" width="${w}" height="${Y(b[i]) - Y(b[i] + c[i])}" fill="var(--c1)" opacity="${op}"/>`;
      if (b[i] && c[i] && n <= 20) svg += `<text class="tot" x="${x + w / 2}" y="${Y(b[i] + c[i]) - 5}" text-anchor="middle">${(c[i] / (b[i] + c[i]) * 100).toFixed(1)}%</text>`;
      if ((n - 1 - i) % every === 0) svg += `<text x="${x + w / 2}" y="${H - 8}" text-anchor="middle">${esc(l)}${P.partial[i] ? '*' : ''}</text>`;
      svg += `<rect data-i="${i}" x="${L + i * bw}" y="${Tp}" width="${bw}" height="${ih}" fill="transparent"/>`;
    });
    $('dv').innerHTML = svg;
    csvSet('dv', ['기간', '외지인', '외국인', '외국인 비중(%)', '진행 중'], P.keys.map((k, i) => [k, b[i] ?? '', c[i] ?? '', b[i] && c[i] ? +(c[i] / (b[i] + c[i]) * 100).toFixed(2) : '', P.partial[i] ? 'Y' : '']));
    attachTip($('dv'), $('dv-tip'), i => `<b>${esc(labels[i])}${P.partial[i] ? ' (진행 중)' : ''}</b><br><span class="sw" style="background:var(--c0)"></span>외지인 ${b[i] == null ? '자료 없음' : fmt(Math.round(b[i] / 1e4)) + '만 명(연인원)'}<br><span class="sw" style="background:var(--c1)"></span>외국인 ${c[i] == null ? '자료 없음' : fmt(Math.round(c[i] / 1e4)) + '만 명(연인원)'}${b[i] && c[i] ? `<br>외국인 비중 ${(c[i] / (b[i] + c[i]) * 100).toFixed(2)}%` : ''}`);
    const name = U ? regionName() : regLabel(curReg());
    $('dv-sub').textContent = `${name}${!U && state.dong >= 0 ? ' (방문자 자료는 시군구 단위)' : ''} · 한국관광공사 데이터랩 휴대폰 기반 방문자 연인원(그 기간 날마다 센 방문자를 더한 값), ${visits.last.slice(0, 4)}.${visits.last.slice(4, 6)}.${visits.last.slice(6)}까지`;
    $('dv-note').textContent = (dvMode === 'line' ? '선 보기는 외지인(왼쪽 축)과 외국인(오른쪽 축)의 눈금이 다릅니다. ' : '')
      + `${dvMode === 'bar' ? '막대' : '점'} 하나는 그 ${dvPer === 'y' ? '해' : '분기'} 안에서 날마다 센 방문자를 더한 값(연인원)이고, 앞 기간부터 쌓아 올린 값이 아닙니다. ${dvMode === 'bar' ? '막대는 외지인 위에 외국인을 얹어 그렸습니다. ' : ''}` + '외지인은 다른 지역에서 온 내국인입니다. 외국인 자료는 기초 2019년·광역 2020년부터라 그 전에는 외지인만 그립니다. 흐린 막대·점선(*)은 아직 다 모이지 않은 기간입니다.'
      + (regs.length > 1 ? ' 여러 기초를 합친 값이라 여러 곳을 들른 사람은 중복으로 셉니다.' : '');
  }
  $('dv-per').addEventListener('click', e => { const x = e.target.closest('button'); if (x) { dvPer = x.dataset.v; renderDemandVis(); } });
  $('dv-mode').addEventListener('click', e => { const x = e.target.closest('button'); if (x) { dvMode = x.dataset.v; renderDemandVis(); } });

  /* ---------- 관광 수요 대비 숙소 ----------
     관광지·방문자 수는 시군구까지만 있으므로 이 칸은 시군구 단위에서 멈춥니다. */
  const VIS = meta.visitors;
  const tourSel = g => g ? g.reduce((s, v, i) => s + (state.tour.has(i) ? v : 0), 0) : 0;
  let supToken = 0, supRows = [];
  async function renderSupply() {
    const token = ++supToken, si = state.sido, gi = state.sgg, mode = state.sup;
    for (const id of ['sup-kpis', 'sup-ratio-card', 'sup-tour']) $(id).hidden = !!U;
    if (U) { $('sup-sub').textContent = ''; $('sup-note').textContent = '여러 지역을 묶어 보는 중(합쳐 보기·광주시 등)에는 이 칸 대신 "지역 비교" 탭의 지표 표에서 방문자 대비 숙소를 보세요.'; return; }
    const atSgg = si >= 0 && gi >= 0;
    const regName = si < 0 ? '전국' : S[si].name + (atSgg ? ' ' + S[si].sgg[gi] : '');
    // 영업 중 숙소 (선택 업종) by child area: 광역 (전국 보기) or 기초 (광역 보기)
    const lod = {};
    if (!D) { for (const r of cube) if (r[3] === 0 && state.types.has(r[2])) lod[r[0]] = (lod[r[0]] || 0) + r[5]; }
    else for (const r of D.rows) if (r[6] === 0 && state.types.has(r[2])) lod[r[3]] = (lod[r[3]] || 0) + 1;
    const kids = si < 0 ? S.map((s, i) => ({ k: i, name: s.name, vis: s.vis, tour: (s.tour || []).reduce((a, g) => a + tourSel(g), 0), lod: lod[i] || 0, pop: s.pop }))
      : S[si].sgg.map((g, i) => ({ k: i, name: g, vis: (S[si].visg || [])[i], tour: tourSel((S[si].tour || [])[i]), lod: lod[i] || 0, pop: (S[si].popg || [])[i] }));
    const sel = atSgg ? kids.filter(c => c.k === gi) : kids;
    const sum = f => sel.reduce((a, c) => a + (c[f] || 0), 0);
    const vj = mode === 'for' ? 1 : 0, vOf = c => c.vis ? c.vis[vj] : null, vName = mode === 'for' ? '외국인' : '외지인';
    const L = sum('lod'), TT = sum('tour'), VO = sel.reduce((a, c) => a + (c.vis ? c.vis[0] : 0), 0), VF = sel.reduce((a, c) => a + (c.vis ? c.vis[1] : 0), 0);
    const perVis = (l, v) => v ? l / (v / 1e6) : null, perTour = (l, t) => t ? l / t : null, perPop = (l, p) => p ? l / (p / 1e3) : null;
    const PP = sel.reduce((a, c) => a == null || !c.pop ? null : a + c.pop, 0);
    const man = v => VIS && v ? fmt(Math.round(v / 1e4)) + '만' : '-';
    $('sup-kpis').innerHTML = [
      [fmt(L), `${regName} 영업 숙소 (선택 업종)`],
      [man(VO), VIS ? '연간 외지인 방문자 연인원' : '방문자 자료 없음'],
      [man(VF), VIS ? '연간 외국인 방문자 연인원' : '방문자 자료 없음'],
      mode === 'tour' ? [TT ? perTour(L, TT).toFixed(1) : '-', state.tour.size ? '관광지 1곳당 숙소 (선택 관광 유형)' : '관광 유형을 고르세요']
        : mode === 'pop' ? [perPop(L, PP)?.toFixed(1) ?? '-', '주민 1천 명당 숙소 (주민등록 인구)']
        : [perVis(L, vj ? VF : VO)?.toFixed(1) ?? '-', `${vName} 방문자 연인원 100만 명당 숙소`],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${k[1]}</span></div>`).join('');
    $('sup-sub').textContent = `${regName} 기준. 숙소가 수요보다 적은 곳과 관광지 주변 숙소 공백을 봅니다.`;

    // child-area ranking, fewest lodgings per demand first
    // 주민 기준: 광역·시군구는 주민등록 인구, 시군구를 고르면 그 안의 읍·면·동(생활계 인구현황)별로 많은 순
    const dongKids = atSgg && mode === 'pop' && D && D.dpop && D.dpop[gi] ? (D.dongs[gi] || []).map((nm, d) => ({ k: d, name: nm, pop: D.dpop[gi][d],
      lod: D.rows.reduce((a, r) => a + (r[6] === 0 && state.types.has(r[2]) && r[3] === gi && r[4] === d), 0) })) : null;
    const hasDpop = atSgg && D && D.dpop && D.dpop[gi] && D.dpop[gi].some(x => x);
    $('sup-ratio-card').hidden = atSgg && !hasDpop;
    if (atSgg && hasDpop && mode !== 'pop') {  // 시군구 안에서는 읍·면·동별 주민 기준만 비교할 수 있음
      $('sup-ratio-title').textContent = '읍·면·동별 비교';
      $('sup-ratio').innerHTML = '<p class="note">시군구를 고른 상태에서는 \'주민 기준\'을 누르면 읍·면·동별 주민 1천 명당 숙소를 볼 수 있습니다(방문자·관광지는 시군구 단위 자료라 읍·면·동별로 나눌 수 없음).</p>';
      $('sup-ratio-note').textContent = ''; csvSet('sup-ratio', [], []);
    }
    document.querySelectorAll('#sup-seg button').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.m === mode));
      b.disabled = b.dataset.m === 'pop' ? !S.some(x => x.pop) : b.dataset.m !== 'tour' && !VIS; });
    if (mode === 'pop' && (!atSgg || dongKids)) {
      const MINP = 100, list = (dongKids || kids).filter(c => c.pop >= MINP).map(c => ({ ...c, r: perPop(c.lod, c.pop) })).sort((a, b) => b.r - a.r);
      const avg = dongKids ? perPop(dongKids.reduce((a, c) => a + c.lod, 0), dongKids.reduce((a, c) => a + (c.pop || 0), 0)) : perPop(L, PP);
      const lbl = dongKids ? '읍·면·동' : childLabel();
      $('sup-ratio-title').textContent = `${lbl}별 주민 1천 명당 숙소 · 많은 순`;
      $('sup-ratio').innerHTML = rowsHTML(list.map(c => ({ k: c.k, name: c.name, value: c.r, mark: avg, label: c.r.toFixed(1) + '곳',
        extra: `숙소 ${fmt(c.lod)} · 주민 ${fmt(c.pop)}`, color: avg && c.r > avg * 2 ? 'var(--closed)' : 'var(--c0)' })), { button: true }) || '<p class="note">비교할 자료가 없습니다.</p>';
      csvSet('sup-ratio', [lbl, '영업 숙소', '주민', '주민 1천 명당 숙소'], list.map(c => [c.name, c.lod, c.pop, c.r.toFixed(2)]));
      const small = (dongKids || kids).filter(c => c.pop != null && c.pop < MINP).map(c => c.name), none = (dongKids || kids).filter(c => !c.pop).length;
      $('sup-ratio-note').textContent = `세로선은 ${regName} 평균, 빨간 막대는 평균의 2배 넘는 곳(주민에 비해 숙소가 많아 생활권과 관광이 겹치는 곳)입니다. `
        + (dongKids ? `읍·면·동 주민은 국립환경과학원 생활계 인구현황(${meta.dpop_year || '-'}년, 법정동 기준, 내국인+외국인)이라 시군구의 주민등록 인구(월말)와 조금 다를 수 있습니다. 주민 ${MINP}명 미만인 곳은 뺐습니다${small.length ? `(${small.join(', ')})` : ''}. ${none ? `주민 자료가 없는 곳 ${none}곳.` : ''}`
          : `주민은 행정안전부 주민등록 인구(${popYm()})입니다. 시군구를 고르면 읍·면·동별로 나옵니다.`);
    } else if (!atSgg) {
      const isVis = mode !== 'tour';
      const f = isVis ? c => perVis(c.lod, vOf(c)) : c => perTour(c.lod, c.tour);
      const minD = si < 0 ? 1 : 5;
      const list = kids.filter(c => isVis ? vOf(c) : c.tour && c.tour >= minD).map(c => ({ ...c, r: f(c) })).sort((a, b) => a.r - b.r);
      const avg = isVis ? perVis(L, vj ? VF : VO) : perTour(L, TT);
      $('sup-ratio-title').textContent = `${childLabel()}별 ${isVis ? vName + ' 방문자 연인원 100만 명당' : '관광지 1곳당'} 숙소 · 적은 순`;
      $('sup-ratio').innerHTML = rowsHTML(list.map(c => ({ k: c.k, name: c.name, value: c.r, mark: avg, label: c.r.toFixed(1) + '곳',
        extra: isVis ? fmt(Math.round(vOf(c) / 1e4)) + '만 명(연인원)' : '관광지 ' + fmt(c.tour), color: c.r < avg * .5 ? 'var(--closed)' : 'var(--c0)' })), { button: true })
        || '<p class="note">비교할 자료가 없습니다.</p>';
      csvSet('sup-ratio', [childLabel(), '영업 숙소', isVis ? `연간 ${vName}` : '관광지', isVis ? `${vName} 방문자 연인원 100만 명당 숙소` : '관광지 1곳당 숙소'],
        list.map(c => [c.name, c.lod, isVis ? vOf(c) : c.tour, c.r.toFixed(2)]));
      const miss = isVis ? kids.filter(c => !vOf(c)).map(c => c.name) : [];
      $('sup-ratio-note').textContent = (isVis
        ? `세로선은 ${regName} 평균, 빨간 막대는 평균의 절반 미만입니다. 방문자 연인원은 한국관광공사 데이터랩 ${VIS.from.slice(0, 4)}.${VIS.from.slice(4, 6)}~${VIS.to.slice(0, 4)}.${VIS.to.slice(4, 6)} 기준 일별 방문자 합계를 1년치로 환산했습니다.`
        : `세로선은 ${regName} 평균, 빨간 막대는 평균의 절반 미만입니다. 관광 유형은 지도 옆 체크박스를 따릅니다${si >= 0 ? ' · 관광지 5곳 미만 지역은 뺐습니다' : ''}.`)
        + (miss.length ? ` 방문자 자료 없음: ${miss.join(', ')}.` : '')
        + ((p => p.length && isVis ? ` ${p.join(', ')}는 신설 구라 집계 기간이 짧아 연간으로 환산했습니다.` : '')(si < 0 || !VIS ? [] : VIS.partial.filter(x => x.startsWith(S[si].name + ' ')).map(x => x.slice(S[si].name.length + 1))));
    }

    // attractions with the fewest / most lodgings nearby (광역을 골랐을 때)
    $('sup-tour').hidden = si < 0;
    if (si < 0) { $('sup-note').textContent = '광역을 고르면 관광지별 주변 숙소 수가 나옵니다.'; return; }
    const rows = await loadTour(si);
    if (token !== supToken) return;
    supRows = rows.filter(r => state.tour.has(r[2]) && (gi < 0 || r[3] === gi) && r[9] != null);
    const idx = supRows.map((_, i) => i);
    const gap = [...idx].sort((a, b) => supRows[a][9] - supRows[b][9] || supRows[a][8] - supRows[b][8]).slice(0, 12);
    const dense = [...idx].sort((a, b) => supRows[b][8] - supRows[a][8]).slice(0, 12);
    const mx3 = Math.max(1, ...gap.map(i => supRows[i][9])), mx1 = Math.max(1, ...dense.map(i => supRows[i][8]));
    const row = (i, v, mx, label, extra) => { const r = supRows[i];
      return `<button class="row" data-ti="${i}"><span class="nm"><span class="sw ring" style="border-color:${TOUR_COL[r[2]]}"></span><span title="${esc(r[5])}">${esc(r[4])}</span></span><span class="track"><i style="width:${v / mx * 100}%;background:${TOUR_COL[r[2]]}"></i></span><span class="val">${label}<em>${extra}</em></span></button>`; };
    $('sup-gap').innerHTML = gap.map(i => row(i, supRows[i][9], mx3, `${fmt(supRows[i][9])}곳`, `1km ${fmt(supRows[i][8])}`)).join('') || '<p class="note">관광지가 없습니다.</p>';
    $('sup-dense').innerHTML = dense.map(i => row(i, supRows[i][8], mx1, `${fmt(supRows[i][8])}곳`, `3km ${fmt(supRows[i][9])}`)).join('') || '<p class="note">관광지가 없습니다.</p>';
    const zero = supRows.filter(r => r[9] === 0).length;
    $('sup-note').textContent = supRows.length ? `${regName} 관광지 ${fmt(supRows.length)}곳 중 ${fmt(zero)}곳(${pct(zero, supRows.length)})은 반경 3km 안에 영업 중인 숙소가 없습니다. 주변 숙소 수는 업종 선택과 관계없이 야영장을 뺀 영업 중 숙소 전체입니다. 이름을 누르면 지도로 이동합니다.` : '';
  }
  $('sup-seg').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !b.disabled) { state.sup = b.dataset.m; renderSupply(); } });
  const flyTo = e => {
    const b = e.target.closest('button[data-ti]'); if (!b || !mapReady) return;
    const r = supRows[+b.dataset.ti];
    map.flyTo({ center: [r[1], r[0]], zoom: 14 });
    new maplibregl.Popup({ maxWidth: '260px' }).setLngLat([r[1], r[0]]).setHTML(`<b>${esc(r[4])}</b><br>${esc(TOUR.types[r[2]])}<br>영업 숙소 반경 1km ${fmt(r[8])}곳 · 3km ${fmt(r[9])}곳`).addTo(map);
    $('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  $('sup-gap').addEventListener('click', flyTo);
  $('sup-dense').addEventListener('click', flyTo);

  /* ---------- 뜨는 지역 · 지는 지역 ----------
     최근 3년(올해 포함) 신규 인허가 − 폐업 = 순증, 증가율 = 순증 ÷ 3년 전 말 운영 중(영업+휴업) 시설 수. */
  function renderTrend(names) {
    const Y3 = yNow - 3, inW = y => y > Y3 && y <= yNow;
    const m = {}, tot = { nw: 0, cl: 0, base: 0 };
    const add = (ch, f, w) => { tot[f] += w; if (ch != null && ch >= 0) (m[ch] ||= { nw: 0, cl: 0, base: 0 })[f] += w; };
    if (!D) {
      for (const r of cube) { if (!state.types.has(r[2])) continue; if (inW(r[4])) add(r[0], 'nw', r[5]); if (r[3] < 2 && r[4] && r[4] <= Y3) add(r[0], 'base', r[5]); }
      for (const r of close) { if (!state.types.has(r[2])) continue; if (inW(r[3])) add(r[0], 'cl', r[5]); if (r[4] && r[4] <= Y3 && r[3] > Y3) add(r[0], 'base', r[5]); }
    } else for (const r of D.rows) {
      if (!inDetail(r) || !state.types.has(r[2])) continue;
      const ch = childOfRow(r);
      if (inW(r[7])) add(ch, 'nw', 1);
      if (inW(r[8])) add(ch, 'cl', 1);
      if (r[7] && r[7] <= Y3 && (r[6] < 2 || r[8] > Y3)) add(ch, 'base', 1);
    }
    const g = x => x.base ? (x.nw - x.cl) / x.base : null, sg = v => (v >= 0 ? '+' : '') + fmt(v);
    const net = tot.nw - tot.cl;
    $('tr-kpis').innerHTML = [
      [fmt(tot.nw), `${Y3 + 1}~${yNow} 신규 인허가`], [fmt(tot.cl), '같은 기간 폐업'], [sg(net), '순증'],
      [tot.base ? (net >= 0 ? '+' : '') + (net / tot.base * 100).toFixed(1) + '%' : '-', `증가율 (${Y3}년 말 ${fmt(tot.base)}곳 대비)`],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${k[1]}</span></div>`).join('');
    $('tr-sub').textContent = `${regionName()} · 선택 업종 · ${yNow}년은 진행 중`;
    const minBase = [0, 30, 10, 5, 0][level()];
    const list = Object.entries(m).filter(([, x]) => x.base >= Math.max(1, minBase)).map(([k, x]) => ({ k, x, g: g(x) }));
    const mx = Math.max(1e-9, ...list.map(e => Math.abs(e.g)));
    const row = e => `<button class="row" data-k="${e.k}" title="신규 ${fmt(e.x.nw)} · 폐업 ${fmt(e.x.cl)} · ${Y3}년 말 ${fmt(e.x.base)}곳"><span class="nm"><span>${esc(names[e.k] ?? '(미상)')}</span></span>
      <span class="track"><i style="width:${Math.abs(e.g) / mx * 100}%;background:${e.g >= 0 ? 'var(--ok)' : 'var(--closed)'}"></i></span>
      <span class="val">${e.g >= 0 ? '+' : ''}${(e.g * 100).toFixed(1)}%<em>${sg(e.x.nw - e.x.cl)}곳</em></span></button>`;
    const up = [...list].sort((a, b) => b.g - a.g), n = Math.min(10, Math.ceil(list.length / 2));
    const empty = level() >= 4 ? '<p class="note">더 작은 지역 단위가 없습니다.</p>' : '<p class="note">비교할 지역이 부족합니다.</p>';
    $('tr-up').innerHTML = up.slice(0, n).map(row).join('') || empty;
    $('tr-down').innerHTML = up.slice(-n).reverse().map(row).join('') || empty;
    $('tr-note').textContent = `${Y3}년 말 운영 시설이 ${Math.max(1, minBase)}곳 이상인 ${childLabel() || '지역'}만 비교합니다. 막대에 마우스를 올리면 신규·폐업 수가 보입니다. 폐업일이 없는 폐업 시설은 빠집니다.`;
    return tot;
  }

  /* ---------- 외국인관광 도시민박 입지 ---------- */
  const MB = T.findIndex(t => t.cat === '외국인관광 도시민박업');
  const ZN = meta.zones || [], BD = meta.bldgs || [];
  const ZC = ['var(--c0)', 'var(--c1)', 'var(--c3)', 'var(--c2)', '#9aa3ab'];
  const BC = ['var(--c6)', 'var(--c4)', 'var(--c0)', 'var(--c3)', '#9aa3ab'];
  $('mb-sec').hidden = MB < 0 || !ZN.length;
  $('mb-legend').innerHTML = BD.map((z, i) => `<span><i style="background:${BC[i]}"></i>${esc(z)}</span>`).join('');
  function renderMinbak(names) {
    if (MB < 0 || !ZN.length) return;
    const z = ZN.map(() => 0), b = BD.map(() => 0), area = {};
    let n = 0;
    const add = (ch, zi, bi, w) => { n += w; z[zi] += w; b[bi] += w; if (ch != null && ch >= 0) (area[ch] ||= BD.map(() => 0))[bi] += w; };
    if (!D) { for (const r of minbak) if (r[2] === 0) add(r[0], r[3], r[4], r[5]); }
    else for (const r of D.rows) if (r[2] === MB && r[6] === 0 && inDetail(r) && r[14] >= 0) add(childOfRow(r), r[14], r[15], 1);
    const known = n - z[ZN.length - 1];
    // 외국인 방문자 대비: 시군구까지만
    const visF = r => ((r.gi < 0 ? S[r.si].vis : (S[r.si].visg || [])[r.gi]) || [0, 0])[1];
    const v = U ? U.regs.reduce((a, r) => a + visF(r), 0) : state.sido < 0 ? S.reduce((a, s) => a + (s.vis ? s.vis[1] : 0), 0)
      : state.sgg < 0 ? (S[state.sido].vis || [0, 0])[1] : ((S[state.sido].visg || [])[state.sgg] || [0, 0])[1];
    const vReg = U ? '선택 지역' : state.sido < 0 ? '전국' : state.sgg < 0 ? S[state.sido].name : S[state.sido].sgg[state.sgg];
    $('mb-kpis').innerHTML = [
      [fmt(n), `${regionName()} 영업 중 도시민박`],
      [pct(z[0], known), `주거지역 비율 (용도지역 확인된 ${fmt(known)}곳 중)`],
      [pct(z[ZN.length - 1], n), '용도지역 미상'],
      [VIS && v && level() <= 2 ? (n / (v / 1e6)).toFixed(1) : '-', VIS ? `외국인 방문자 연인원 100만 명당 (${esc(vReg)})` : '방문자 자료 없음'],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${k[1]}</span></div>`).join('');
    $('mb-sub').textContent = '도시민박은 주민이 사는 주택에서만 할 수 있어 주거지역 비중이 높은 것은 정상입니다. 볼 것은 특정 동네에 몰리는지입니다.';
    const bars = (vals, labels, cols) => rowsHTML(vals.map((x, i) => ({ name: labels[i], value: x / (n || 1), color: cols[i], label: pct(x, n), extra: fmt(x) + '곳' })), {});
    $('mb-zone').innerHTML = n ? bars(z, ZN, ZC) : '<p class="note">자료가 없습니다.</p>';
    $('mb-bldg').innerHTML = n ? bars(b, BD, BC) : '';
    const areas = Object.entries(area).map(([k, x]) => [k, x, x.reduce((p, q) => p + q, 0)]).sort((p, q) => q[2] - p[2]);
    $('mb-area-title').textContent = level() >= 4 ? '' : `도시민박이 몰린 ${childLabel()} · 건물 용도별`;
    csvSet('mb-area', [childLabel() || '지역', '영업 도시민박', ...BD], areas.map(([k, x, t]) => [names[k] ?? '(미상)', t, ...x]));
    $('mb-area').innerHTML = areas.map(([k, x, t]) => `<button class="row" data-k="${k}"><span class="nm"><span>${esc(names[k] ?? '(미상)')}</span></span>
      <span class="stackbar" style="width:${t / areas[0][2] * 100}%">${x.map((c, i) => c ? `<span style="flex:${c};background:${BC[i]}" title="${esc(BD[i])} ${fmt(c)}"></span>` : '').join('')}</span>
      <span class="val">${fmt(t)}곳<em>${pct(t, n)}</em></span></button>`).join('');
  }

  /* ---------- charts ---------- */
  function axis(top, step, L, R, Tp, ih, W) {
    let s = '';
    for (let v = 0; v <= top; v += step) { const y = Tp + ih - v / top * ih; s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/><text x="${L - 8}" y="${y + 4}" text-anchor="end">${fmt(v)}</text>`; }
    return s;
  }
  const niceStep = mx => [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].find(s => mx / s <= 5) || 50000;
  // 휴대폰에서 가로로 밀어 보는 차트는 다시 그릴 때마다 최근 쪽(오른쪽 끝)을 보여줌(시간 순서가 아닌 산점도·생존 곡선은 그대로)
  document.querySelectorAll('.chartwrap > svg:not(#sd-chart):not(#fd-chart):not(#surv)').forEach(svg => new MutationObserver(() => {
    const w = svg.parentElement; if (w.scrollWidth > w.clientWidth) w.scrollLeft = w.scrollWidth; }).observe(svg, { childList: true }));
  function attachTip(svg, tip, html) {
    const wrap = svg.parentElement;
    svg.onmousemove = e => {
      const r = e.target.closest('rect[data-i]'); if (!r) { tip.hidden = true; return; }
      tip.innerHTML = html(+r.dataset.i); tip.hidden = false;
      const b = wrap.getBoundingClientRect();
      tip.style.left = Math.min(e.clientX - b.left + 14, b.width - tip.offsetWidth - 4) + wrap.scrollLeft + 'px'; tip.style.top = Math.max(0, Math.min(e.clientY - b.top + 10, b.height - tip.offsetHeight - 4)) + 'px';
    };
    svg.onmouseleave = () => { tip.hidden = true; };
  }
  function drawYears(byYear) {
    const P = periods(), years = P.keys;
    const m = years.map(y => byYear[y] || CATS.map(() => 0)), tot = m.map(r => r.reduce((p, q) => p + q, 0));
    const step = niceStep(Math.max(1, ...tot)), top = Math.ceil(Math.max(1, ...tot) / step) * step;
    const L = 52, R = 8, Tp = 18, B = 26, W = 900, H = 300, iw = W - L - R, ih = H - Tp - B, bw = iw / years.length;
    let s = axis(top, step, L, R, Tp, ih, W);
    years.forEach((yv, i) => {
      const x = L + i * bw + bw * .16, w = bw * .68; let acc = 0;
      m[i].forEach((c, ci) => { if (!c) return; const y = Tp + ih - (acc + c) / top * ih; acc += c;
        s += `<rect x="${x}" y="${y}" width="${w}" height="${Math.max(c / top * ih, .5)}" fill="var(--c${ci})" stroke="var(--panel)" stroke-width="1.5"/>`; });
      if (tot[i]) s += `<text class="tot" x="${x + w / 2}" y="${Tp + ih - tot[i] / top * ih - 4}" text-anchor="middle">${fmt(tot[i])}</text>`;
      if ((years.length - 1 - i) % 2 === 0) s += `<text x="${x + w / 2}" y="${H - 8}" text-anchor="middle">${P.label(yv)}${P.partial(yv) ? '*' : ''}</text>`;
      s += `<rect data-i="${i}" x="${L + i * bw}" y="${Tp}" width="${bw}" height="${ih}" fill="transparent"/>`;
    });
    $('year').innerHTML = s;
    $('year-legend').innerHTML = CATS.map((c, i) => `<span><i style="background:var(--c${i})"></i>${esc(c)}</span>`).join('');
    $('year-sub').textContent = `${regionName()} · ${P.span} · ${P.q ? '이번 분기' : yNow + '년'}는 진행 중`;
    attachTip($('year'), $('year-tip'), i => `<b>${P.title(years[i])} ${fmt(tot[i])}곳</b><br>` + m[i].map((c, ci) => c ? `<span class="sw" style="background:var(--c${ci})"></span>${esc(CATS[ci])} ${fmt(c)}<br>` : '').join(''));
  }
  function drawOpenClose(openY, closeY) {
    const P = periods(), years = P.keys;
    const o = years.map(y => openY[y] || 0), c = years.map(y => closeY[y] || 0);
    const mx = Math.max(1, ...o, ...c), step = niceStep(mx), top = Math.ceil(mx / step) * step;
    const L = 52, R = 8, Tp = 18, B = 26, W = 900, H = 280, iw = W - L - R, ih = H - Tp - B, bw = iw / years.length;
    let s = axis(top, step, L, R, Tp, ih, W);
    years.forEach((yv, i) => {
      const w = bw * .34, x1 = L + i * bw + bw * .14, x2 = x1 + w + 1;
      if (o[i]) s += `<rect x="${x1}" y="${Tp + ih - o[i] / top * ih}" width="${w}" height="${o[i] / top * ih}" fill="var(--c0)" rx="1.5"/>`;
      if (c[i]) s += `<rect x="${x2}" y="${Tp + ih - c[i] / top * ih}" width="${w}" height="${c[i] / top * ih}" fill="var(--closed)" rx="1.5"/>`;
      if ((years.length - 1 - i) % 2 === 0) s += `<text x="${L + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle">${P.label(yv)}${P.partial(yv) ? '*' : ''}</text>`;
      s += `<rect data-i="${i}" x="${L + i * bw}" y="${Tp}" width="${bw}" height="${ih}" fill="transparent"/>`;
    });
    $('oc').innerHTML = s;
    attachTip($('oc'), $('oc-tip'), i => `<b>${P.title(years[i])}</b><br><span class="sw" style="background:var(--c0)"></span>인허가 ${fmt(o[i])}<br><span class="sw" style="background:var(--closed)"></span>폐업 ${fmt(c[i])}<br>순증 ${o[i] - c[i] >= 0 ? '+' : ''}${fmt(o[i] - c[i])}`);
  }

  /* ---------- 연도별 / 분기별 (인허가 차트들이 함께 바뀜) ---------- */
  document.addEventListener('click', e => {
    const b = e.target.closest('.per-seg button'); if (!b || b.dataset.v === state.per) return;
    state.per = b.dataset.v;
    document.querySelectorAll('.per-seg button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === state.per)));
    update(false);
  });

  /* ---------- 정책 맥락: 규제·지정 현황, 노후 숙박, 지표 조합으로 본 정책 검토 신호 ---------- */
  let polMode = 'all';
  const polGis = r => r.si < 0 ? null : gisOf(r) || S[r.si].sgg.map((_, gi) => gi);
  const polEach = (r, f) => { if (r.si < 0) S.forEach((sd, si) => sd.sgg.forEach((_, gi) => f(si, gi))); else polGis(r).forEach(gi => f(r.si, gi)); };
  function polFacts(r) {  // 지역 r의 규제·지정·노후 숙박 값(업종 선택과 무관)
    let d1 = 0, d2 = 0, on = 0, o30 = 0, mb = 0, mbz = 0, mbr = 0;
    const MBC = CATS.indexOf('외국인관광 도시민박업');
    polEach(r, (si, gi) => { const d = (S[si].decl || [])[gi]; d1 += d === 1; d2 += d === 2; const [n, , x] = oldOf(si, gi); on += n; o30 += x; });
    for (const c of cube) if (c[3] === 0 && catOf[c[2]] === MBC && inReg(r, c[0], c[1])) mb += c[5];
    const RES = ZN.indexOf('주거지역'), UNK = ZN.indexOf('미상');
    for (const m of minbak) if (m[2] === 0 && inReg(r, m[0], m[1]) && m[3] !== UNK) { mbz += m[5]; if (m[3] === RES) mbr += m[5]; }
    const u = urbanOf(r), single = r.si >= 0 && r.grp == null;
    const land = !meta.land_year || !single ? null : r.gi < 0 ? S[r.si].land_sido : (S[r.si].land || [])[r.gi];
    const ol = !meta.vworld_year || !single ? null : r.gi < 0 ? S[r.si].oldland_sido : (S[r.si].oldland || [])[r.gi];  // [공시지가 중위, 그 수, 용도지역 확인, 상업지역]
    return { decl: declOf(r), d1, d2, sgg: r.gi >= 0 || r.grp != null, on, o30, old30: on >= 10 ? o30 / on : null, mb, mbRes: mbz >= 10 ? mbr / mbz : null, mbz,
      urbanArea: u && u[0] ? u[1] / u[0] : null, urbanPop: u && u[2] ? u[3] / u[2] : null, land, jiga: ol ? ol[0] : null, comm: ol && ol[2] >= 5 ? ol[3] / ol[2] : null, commN: ol ? ol[2] : 0 };
  }
  const PCT = v => v == null ? '·' : (v * 100).toFixed(1) + '%';
  const topP = (P, k) => `상위 ${Math.max(1, Math.round((1 - P[k]) * 100))}%`, lowP = (P, k) => `하위 ${Math.max(1, Math.round(P[k] * 100))}%`;
  // [이름, 조건 설명, 조건(me, P, f), 문장]: P는 비교 대상 안 백분위(0~1)
  const POL_RULES = [
    ['노후 숙박 재생', '영업 여관·여인숙 10곳 이상, 그중 인허가 30년 이상 50% 이상, 용도지역이 확인된 30년 이상 시설(5곳 이상)의 50% 이상이 상업지역',
      (me, P, f) => f.old30 != null && f.old30 >= .5 && f.comm != null && f.comm >= .5,
      (me, P, f) => `영업 여관·여인숙 ${fmt(f.on)}곳 중 ${PCT(f.old30)}가 인허가 30년 이상이고, 용도지역이 확인된 30년 이상 시설의 ${PCT(f.comm)}가 상업지역입니다(공시지가 중위 ${f.jiga ? fmt(f.jiga) + '원/㎡' : '-'}): 노후 숙박 리모델링·용도 전환(도시재생 연계) 검토 신호.`],
    ['외국인 대응 숙박', '외국인 방문자 비중 백분위 70 이상이면서 외국인 방문자 연인원 100만 명당 숙소 백분위 30 이하',
      (me, P) => P.fshare >= .7 && P.fdens != null && P.fdens <= .3,
      (me, P) => `외국인 방문자 비중은 높은데(${PCT(me.fshare)}, ${topP(P, 'fshare')}) 외국인 방문 대비 숙소는 적습니다(${lowP(P, 'fdens')}): 외국인 대응 숙박(관광호텔·호스텔·외국인관광 도시민박) 확충이나 입지 규제 검토 신호.`],
    ['관광 교통 연계', '대중교통 편리 접근 숙소 비율(SDG 11.2.1 방식) 백분위 20 이하',
      (me, P) => P.sdg != null && P.sdg <= .2,
      (me, P, f) => `역 1km·정류장 500m 안 숙소가 ${PCT(me.sdg)}로 낮습니다(${lowP(P, 'sdg')}): 차 없는 관광객을 위한 관광 교통(수요응답형 교통·셔틀) 연계 검토 신호${f.decl === 1 ? '. 인구감소지역이라 관련 지원사업과 함께 검토할 수 있습니다' : ''}.`],
    ['성수기 수용력', '성수기 집중도 백분위 80 이상',
      (me, P) => P.peak >= .8,
      (me, P) => `가장 붐비는 달의 방문자가 월평균의 ${me.peak.toFixed(2)}배입니다(${topP(P, 'peak')}): 성수기 숙박·교통 수용력 관리(임시 숙박, 수요 분산) 검토 신호.`],
    ['빠른 공급 증가', '최근 3년 순증률 백분위 80 이상이면서 외지인 방문자 연인원 100만 명당 숙소 백분위 80 이상',
      (me, P) => P.growth >= .8 && P.dens >= .8,
      (me, P) => `숙소가 빠르게 늘었고(순증 ${(me.growth * 100).toFixed(1)}%, ${topP(P, 'growth')}) 방문자 대비 숙소도 많습니다(${topP(P, 'dens')}): 공급 과잉·가격 경쟁 모니터링 신호.`],
    ['잦은 진입·이탈', '신생률·소멸률 백분위 모두 80 이상',
      (me, P) => P.birth >= .8 && P.death >= .8,
      (me, P) => `지난해 신생률 ${PCT(me.birth)}, 소멸률 ${PCT(me.death)}로 둘 다 높습니다: 진입·이탈이 잦은 시장이라 창업 지원보다 경영 안정·품질 관리 검토 신호.`],
    ['주민 수용성', '주민 1천 명당 하루 외지인 방문자 백분위 90 이상',
      (me, P) => P.tpi >= .9,
      (me, P) => `주민 1천 명당 하루 외지인 방문자가 ${me.tpi.toFixed(1)}명입니다(${topP(P, 'tpi')}): 혼잡·생활 불편 등 주민 수용성 관리(오버투어리즘 대응) 검토 신호.`],
    ['체류 전환', '숙박 비중 지수 백분위 20 이하이면서 주민 1천 명당 하루 외지인 방문자 백분위 50 이상',
      (me, P) => P.k2102 != null && P.k2102 <= .2 && P.tpi >= .5,
      (me, P) => `방문자는 적지 않은데 숙박 비중 지수가 낮습니다(${lowP(P, 'k2102')}): 당일 방문을 체류로 바꾸는 숙박 연계 상품 검토 신호.`],
    ['방문 대비 숙소 적음', '외지인 방문자 연인원 100만 명당 숙소 백분위 10 이하',
      (me, P) => P.dens != null && P.dens <= .1,
      (me, P) => `외지인 방문 대비 숙소가 매우 적습니다(100만 명당 ${me.dens.toFixed(1)}곳, ${lowP(P, 'dens')}): 숙박 공급 부족이거나 인근 지역 숙소에 기대는 구조일 수 있어 인접 지역과 함께 볼 신호.`],
  ];
  const polHits = (me, P, f) => POL_RULES.filter(x => { try { return x[2](me, P, f); } catch { return false; } });
  // 규제·지정 현황표 [항목, 이 지역, 전국, 출처]: 정책 맥락 탭과 진단 리포트가 함께 씀
  function polRows(f, nf) {
    const declTxt = x => x.sgg ? ['해당 없음', '인구감소지역', '인구감소관심지역'][x.decl] : `인구감소지역 ${x.d1}곳 · 관심지역 ${x.d2}곳`;
    return [
      ['인구감소지역 지정', declTxt(f), declTxt(nf), '행정안전부 2026.10.7 지정'],
      ['법정 도시지역 면적 비율', PCT(f.urbanArea), PCT(nf.urbanArea), `국토교통부 도시계획현황 ${meta.urban_year || ''}`],
      ['도시지역 거주 인구 비율', PCT(f.urbanPop), PCT(nf.urbanPop), `국토교통부 도시계획현황 ${meta.urban_year || ''}`],
      [`지가변동률 (${meta.land_year || '-'})`, f.land == null ? '·' : `${f.land >= 0 ? '+' : '−'}${Math.abs(f.land).toFixed(2)}%`, '·', '한국부동산원 R-ONE (광역·시군구 하나일 때만)'],
      ['영업 여관·여인숙', fmt(f.on) + '곳', fmt(nf.on) + '곳', '인허가 데이터'],
      ['그중 인허가 30년 이상', PCT(f.old30), PCT(nf.old30), '인허가일 기준'],
      ['30년 이상 여관·여인숙 공시지가 중위', f.jiga ? fmt(f.jiga) + '원/㎡' : '·', '·', `VWorld 개별공시지가 ${meta.vworld_year || ''}`],
      ['그중 상업지역 입지 비율', f.comm == null ? '·' : `${PCT(f.comm)} (${fmt(f.commN)}곳 중)`, '·', 'VWorld 용도지역(확인된 시설만)'],
      ['영업 외국인관광 도시민박', fmt(f.mb) + '곳', fmt(nf.mb) + '곳', '인허가 데이터'],
      ['그중 주거지역 입지 비율', f.mbRes == null ? '·' : `${PCT(f.mbRes)} (${fmt(f.mbz)}곳 중)`, PCT(nf.mbRes), '인허가 원자료 용도지역(미상 제외)'],
    ];
  }
  /* ---------- 노후 숙박 재생 후보: 고른 지역의 오래된 여관·여인숙을 시설 단위로 점수화 (업종 선택과 무관) ----------
     점수(0~100) = 업력 35 × min(1, (업력−20)/30) + 입지 30 × (상업지역 1, 준주거·준공업 0.5, 그 밖·미확인 0)
                 + 관광 소비 수요 20 × 시군구 외지인 소비액 지수(최근 12개월 평균)의 전국 시군구 백분위 + 규모 15 × min(1, 객실/40) */
  let regenMin = 30, regenAll = false, regenDem = null;
  const REGEN_T = T.map((t, i) => i).filter(i => ['여관업', '여인숙업'].includes(T[i].name));
  function regenDemand() {  // 'si:gi' → 0~1 백분위 (kix 2201). kix가 바뀌면 다시
    if (regenDem && regenDem.kix === kix) return regenDem.p;
    const p = {};
    if (kix) {
      const j = kix.ix.findIndex(x => x[0] === '2201');
      const vals = j < 0 ? [] : Object.entries(kix.v).filter(([k]) => k.includes(':')).map(([k, v]) => { const xs = v[j].slice(-12).filter(x => x != null); return [k, xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null]; }).filter(x => x[1] != null);
      const sorted = vals.map(x => x[1]).sort((a, b) => a - b);
      for (const [k, v] of vals) { const lo = sorted.filter(x => x < v).length, eq = sorted.filter(x => x === v).length; p[k] = (lo + eq / 2) / sorted.length; }
    }
    regenDem = { kix, p };
    return p;
  }
  function renderRegen() {
    const head = $('regen-sub');
    $('regen-seg').innerHTML = [30, 20].map(y => `<button data-y="${y}" aria-pressed="${y === regenMin}">인허가 ${y}년 이상</button>`).join('');
    if (!D) { head.textContent = '광역이나 기초 지자체를 고르면 그 지역의 오래된 여관·여인숙을 재생 우선순위로 보여 줍니다.'; $('regen-kpis').innerHTML = ''; $('regen-table').innerHTML = ''; csvSet('regen-table', [], []); return; }
    const VZ = meta.vzones || [], dem = regenDemand();
    const sggKey = x => U ? `${U.regs[x[3]].si}:${U.regs[x[3]].gi}` : `${state.sido}:${x[3]}`;
    const sggName = x => U ? U.names[x[3]] : S[state.sido].sgg[x[3]] || '';
    const zoneS = z => z == null ? 0 : z.includes('상업') ? 1 : /준주거|준공업/.test(z) ? .5 : 0;
    const list = [];
    for (const x of D.rows) {
      if (!inDetail(x) || x[6] !== 0 || !REGEN_T.includes(x[2]) || !(x[7] > 0)) continue;
      const age = yNow - x[7];
      if (age < regenMin) continue;
      const zone = x[17] != null && x[17] >= 0 ? VZ[x[17]] : null, rooms = evRooms(x), d = dem[sggKey(x)];
      const sc = 35 * Math.min(1, Math.max(0, (age - 20) / 30)) + 30 * zoneS(zone) + 20 * (d ?? 0) + 15 * Math.min(1, rooms / 40);
      list.push({ x, age, zone, jiga: x[18] || null, rooms, rep: x[16] > 0, d, sc, sgg: sggName(x), dong: x[4] >= 0 && !U ? ((D.dongs[x[3]] || [])[x[4]] || '') : '' });
    }
    list.sort((a, b) => b.sc - a.sc || b.age - a.age);
    const comm = list.filter(c => c.zone && c.zone.includes('상업')), known = list.filter(c => c.zone).length, jigas = list.map(c => c.jiga).filter(Boolean).sort((a, b) => a - b);
    head.textContent = `${regionName()} · 영업 중인 여관·여인숙 가운데 인허가 ${regenMin}년 이상 · 점수가 높은 순`;
    $('regen-kpis').innerHTML = [
      [fmt(list.length) + '곳', `후보 (객실 ${fmt(Math.round(list.reduce((a, c) => a + c.rooms, 0)))}실)`],
      [fmt(comm.length) + '곳', `상업지역 (용도지역 확인 ${fmt(known)}곳 중 ${known ? Math.round(comm.length / known * 100) : 0}%)`],
      [jigas.length ? fmt(jigas[jigas.length >> 1]) + '원' : '-', '개별공시지가 중위 (원/㎡)'],
      [list.length ? (list.reduce((a, c) => a + c.age, 0) / list.length).toFixed(1) + '년' : '-', '평균 업력'],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${esc(k[1])}</span></div>`).join('');
    const show = regenAll ? list : list.slice(0, 30);
    const multi = !U ? state.sgg < 0 : true;
    $('regen-table').innerHTML = !list.length ? '<tbody><tr><td>조건에 맞는 숙소가 없습니다.</td></tr></tbody>'
      : `<thead><tr><th>순위</th><th style="text-align:left">숙소</th><th style="text-align:left">${multi ? '시군구 · ' : ''}읍·면·동</th><th>업종</th><th>업력</th><th>객실</th><th>용도지역</th><th>공시지가(원/㎡)</th><th>소비 수요</th><th>점수</th></tr></thead><tbody>`
      + show.map((c, i) => `<tr data-i="${i}"${c.x[0] != null ? ' style="cursor:pointer" title="지도에서 보기"' : ''}><td>${i + 1}</td><td style="text-align:left">${esc(c.x[9])}</td><td style="text-align:left">${esc([multi ? c.sgg : '', c.dong].filter(Boolean).join(' '))}</td><td>${esc(T[c.x[2]].name.replace('업', ''))}</td>`
        + `<td>${c.age}년</td><td>${fmt(Math.round(c.rooms))}${c.rep ? '' : '*'}</td><td>${esc(c.zone || '미확인')}</td><td>${c.jiga ? fmt(c.jiga) : '-'}</td><td>${c.d == null ? '-' : '상위 ' + Math.max(1, Math.round((1 - c.d) * 100)) + '%'}</td><td><b>${Math.round(c.sc)}</b></td></tr>`).join('') + '</tbody>';
    $('regen-more').hidden = list.length <= 30;
    $('regen-more').textContent = regenAll ? '상위 30곳만 보기' : `전체 ${fmt(list.length)}곳 보기`;
    $('regen-table').onclick = e => { const tr = e.target.closest('tr[data-i]'); const c = tr && show[+tr.dataset.i]; if (!c || c.x[0] == null || !mapReady) return;
      $('map-sec').scrollIntoView({ behavior: 'smooth', block: 'center' }); map.flyTo({ center: [c.x[1], c.x[0]], zoom: 16 }); };
    csvSet('regen-table', ['순위', '숙소', '시군구', '읍·면·동', '주소', '업종', '인허가일', '업력(년)', '객실', '객실 추정 여부', '용도지역(VWorld)', '개별공시지가(원/㎡)', '시군구 외지인 소비액 지수 백분위', '점수'],
      list.map((c, i) => [i + 1, c.x[9], c.sgg, c.dong, c.x[10], T[c.x[2]].name, c.x[11], c.age, Math.round(c.rooms), c.rep ? '' : '업종 중앙값', c.zone || '', c.jiga || '', c.d == null ? '' : Math.round(c.d * 100), Math.round(c.sc)]));
  }
  $('regen-seg').addEventListener('click', e => { const b = e.target.closest('button[data-y]'); if (b) { regenMin = +b.dataset.y; renderRegen(); } });
  $('regen-more').onclick = () => { regenAll = !regenAll; renderRegen(); };
  function renderPolicy() {
    if (tab !== 'policy') return;  // 비교 대상 전체를 계산하므로 탭을 열었을 때만
    renderRegen();
    const r = unionOn() ? null : curReg();
    $('pol-rules').innerHTML = '<thead><tr><th style="text-align:left">신호</th><th style="text-align:left">조건</th></tr></thead><tbody>'
      + POL_RULES.map(([nm, cond]) => `<tr><td style="text-align:left">${esc(nm)}</td><td style="text-align:left;white-space:normal">${esc(cond)}</td></tr>`).join('') + '</tbody>';
    if (!r) { $('pol-title').textContent = '정책 맥락'; $('pol-sub').textContent = '합쳐 보기 중에는 낼 수 없습니다. 상단에서 지역 하나를 고르세요.'; ['pol-signals', 'pol-table'].forEach(id => { $(id).innerHTML = ''; }); return; }
    const f = polFacts(r);
    $('pol-title').innerHTML = `정책 맥락 · ${esc(regLabel(r))}${declBadge(r)}`;
    $('pol-sub').textContent = `${state.types.size < T.length ? '검토 신호는 선택한 업종 기준 · ' : ''}규제·지정 현황과 노후 숙박, 그리고 종합 지표의 조합으로 본 정책 검토 신호입니다.`;
    $('pol-peer').hidden = !(r.gi >= 0 || r.grp != null);
    document.querySelectorAll('#pol-peer button').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.v === polMode)); if (b.dataset.v === 'type') b.hidden = typOf(r) == null; });
    if (r.si < 0) $('pol-signals').innerHTML = '<li>전국은 비교 대상이 없어 검토 신호를 내지 않습니다. 광역이나 시군구를 고르세요.</li>';
    else {
      const { me, P, peerName } = ovFor(r, polMode);
      const hits = polHits(me, P, f);
      $('pol-signals').innerHTML = hits.length ? hits.map(([nm, , , txt]) => `<li><b>${esc(nm)}</b>: ${esc(txt(me, P, f))}</li>`).join('') + `<li class="note" style="list-style:none;margin-left:-20px">백분위 비교 대상: ${esc(peerName)}</li>`
        : `<li>조건에 맞는 신호가 없습니다(비교 대상: ${esc(peerName)}). 신호가 없다는 것이 문제가 없다는 뜻은 아닙니다.</li>`;
    }
    const rows = polRows(f, polFacts({ si: -1, gi: -1 }));
    $('pol-table').innerHTML = '<thead><tr><th style="text-align:left">항목</th><th>이 지역</th><th>전국</th><th style="text-align:left">출처·기준</th></tr></thead><tbody>'
      + rows.map(x => `<tr><td style="text-align:left">${esc(x[0])}</td><td>${esc(x[1])}</td><td>${esc(x[2])}</td><td style="text-align:left;color:var(--muted)">${esc(x[3])}</td></tr>`).join('') + '</tbody>';
    $('pol-note').textContent = '노후 숙박 행은 업종 선택과 무관하게 숙박업의 여관업·여인숙업만 셉니다. 외국인관광 도시민박의 용도지역은 인허가 원자료의 값이고, 공시지가 표의 용도지역(VWorld)과 출처가 다릅니다. 지가·공시지가는 광역 또는 시군구 하나를 골랐을 때만 나옵니다.';
    csvSet('pol-table', ['지역', '항목', '이 지역', '전국', '출처·기준'], rows.map(x => [regLabel(r), ...x]));
  }
  $('pol-peer').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { polMode = b.dataset.v; renderPolicy(); } });

  /* ---------- 시군구 유형: 카드·리포트 문구 ---------- */
  function typeTraits(z) {  // 이 지역 자체의 두드러진 점(|z| ≥ 1): 유형 이름과 별개
    if (!TYP || !z) return [];
    return z.map((v, j) => [Math.abs(v), j, v]).filter(x => x[0] >= 1).sort((a, b) => b[0] - a[0]).slice(0, 3)
      .map(([, j, v]) => (TYP.words || [])[j]?.[v > 0 ? 0 : 1] || `${TYP.vars[j].replace(/\(로그\)/, '')} ${v > 0 ? '높음' : '낮음'}`);
  }
  function typeLine(r) {  // {title, sub, own} 또는 null
    if (!TYP) return null;
    const t = typOf(r);
    if (t != null) { const ty = TYP.types[t], own = typeTraits((S[r.si].typz || [])[r.gi]);
      return { title: ty.name, sub: `전국 ${ty.n}개 시군구 · ${ty.traits.length ? ty.traits.slice(0, 4).join(', ') : '뚜렷하게 치우친 특징이 없는 유형'}`,
        own: own.length ? `이 지역에서 두드러진 점: ${own.join(', ')}` : '' };
    }
    if (r.si < 0 || r.grp != null) return null;
    const c = Counter2((S[r.si].typ || []).map(x => TYP.types[x].name));  // 광역: 소속 시군구의 유형 구성
    return { title: '소속 시군구 유형', sub: c.map(([nm, n]) => `${nm} ${n}곳`).join(', '), own: '' };
  }
  const Counter2 = xs => [...xs.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1]);
  function typeCard(r) {
    const l = typeLine(r);
    if (!l) return '';
    return `<div class="sumcard"><h4>지역 유형${tip('전국 시군구를 숙박·방문·외국인·계절성·도시화·업종 구성·노후 숙박 9개 지표로 묶은 유형입니다(k-평균 군집, 매일 다시 계산). 이름은 유형 전체의 중앙값 기준이라 개별 지역과 다를 수 있어, 이 지역 자체의 두드러진 점을 함께 보여 줍니다. 위의 \'같은 유형끼리 비교\'를 누르면 백분위가 같은 유형 안의 위치로 바뀝니다.')}</h4><b style="font-size:17px">${esc(l.title)}</b><small>${esc(l.sub)}</small>${l.own ? `<small>${esc(l.own)}</small>` : ''}</div>`;
  }

  /* ---------- 지역 진단 리포트: 종합 지표·정책 맥락을 A4 두 쪽으로(인쇄 → PDF 저장) ---------- */
  // 리포트의 '객실과 노후도': 고른 지역(D)의 업종별 객실·노후, 노후 비중이 높은 산하 지역 5곳(업력을 아는 숙소 5곳 이상)
  function repAgeHTML(r) {
    if (r.si < 0 || !D) return '';
    const byT = regAgeGroup(x => x[2]), tot = ageSum([...byT.values()]);
    if (!tot.n) return '';
    const P = agePct, names = childNames(), lab = childLabel();
    const bar = a => `<span class="rp-agebar">${a.ageN ? a.band.map((v, i) => v ? `<i style="width:${v / a.ageN * 100}%;background:${AGE_BANDS[i][3]}"></i>` : '').join('') : ''}</span>`;
    const typ = byTypeRows(byT).slice(0, 5).map(([, nm, a]) => `<tr><td>${esc(nm)}</td><td class="n">${fmt(a.n)}</td><td class="n">${a.rn ? fmt(Math.round(a.rooms)) + (a.rep < a.rn ? '*' : '') : '—'}</td><td class="n">${bar(a)} ${P(ageOld(a))}</td></tr>`).join('');
    const byC = names.length ? regAgeGroup(childOfRow) : new Map();
    const olds = [...byC].filter(([k, a]) => k != null && k >= 0 && names[k] != null && a.ageN >= 5).sort((x, y) => ageOld(y[1]) - ageOld(x[1]) || y[1].n - x[1].n).slice(0, 5);
    const est = tot.rn - tot.rep;
    return `<h2>객실과 노후도</h2>
      <p>객실 <b>${fmt(Math.round(tot.rooms))}실</b>${est ? ` (숙소 ${fmt(est)}곳은 객실 수가 비어 업종 중앙값으로 추정, *)` : ''} · 숙소당 ${tot.rn ? (tot.rooms / tot.rn).toFixed(1) : '-'}실 · 평균 업력 ${tot.ageN ? (tot.ageSum / tot.ageN).toFixed(1) : '-'}년 · 인허가 20년 이상 <b>${P(ageOld(tot))}</b> (30년 이상 ${P(tot.ageN ? tot.band[3] / tot.ageN : null)})</p>
      <div class="rp-two"><div><table><thead><tr><th>업종 (객실 많은 순)</th><th>숙소</th><th>객실</th><th>업력 분포 · 20년+</th></tr></thead><tbody>${typ}</tbody></table></div>
      <div>${olds.length ? `<table><thead><tr><th>노후 비중이 높은 ${esc(lab)}</th><th>숙소</th><th>20년+</th><th>30년+</th></tr></thead><tbody>${olds.map(([k, a]) => `<tr><td>${esc(names[k])}</td><td class="n">${fmt(a.n)}</td><td class="n">${P(ageOld(a))}</td><td class="n">${P(a.band[3] / a.ageN)}</td></tr>`).join('')}</tbody></table>` : `<p class="m">${esc(lab || '산하 지역')}별로 나눌 만큼 숙소가 많지 않습니다.</p>`}</div></div>
      <p class="m">막대: ${AGE_BANDS.map(b => b[2]).join(' · ')}. 업력은 인허가 후 지난 햇수(건물 연식 아님). 산하 지역은 숙소 5곳 이상. 펜션·야영장은 객실 칸이 없어 객실에서 뺌.</p>`;
  }
  function reportHTML(r) {
    const { me, P, median, natP, peerName, peerLevel } = ovFor(r, peerMode);
    const F = Object.fromEntries(OV.map(o => [o[0], o[2]])), f = polFacts(r);
    const val = k => me[k] == null ? '-' : F[k](me[k]);
    const pos = k => P[k] == null ? '' : `${peerName} 중 상위 ${Math.max(1, Math.round((1 - P[k]) * 100))}%`;
    const med = k => median(k) == null ? '' : `중위 ${F[k](median(k))}`;
    // 핵심 지표 6개: 공급 규모, 수급, 수용력, 공급 동학, 접근성, 외국인 수요
    const tl = state.dong < 0 ? tlSeries().openY.slice(-11) : null;
    const tiles = [`<div class="rt"><small>영업 숙소</small><b>${fmt(me.n)}곳</b>${tl && tl[0] ? `${spark(tl)}<small>${yNow - 10}년 말 대비 ${(tl[10] >= tl[0] ? '+' : '−') + Math.abs((tl[10] / tl[0] - 1) * 100).toFixed(0)}%</small>` : ''}</div>`]
      .concat(['dens', 'rtfi', 'growth', 'sdg', 'fshare'].map(k => `<div class="rt"><small>${esc(OV_META[k].name)}</small><b>${val(k)}</b><small>${esc([pos(k), med(k)].filter(Boolean).join(' · '))}</small></div>`)).join('');
    // 비교 대상 안에서 두드러진 지표(값이 크다고 좋은 것은 아님)
    const ranked = OV.map(([k]) => k).filter(k => P[k] != null);
    const hi = ranked.filter(k => P[k] >= .8).sort((a, b) => P[b] - P[a]).slice(0, 4), lo = ranked.filter(k => P[k] <= .2).sort((a, b) => P[a] - P[b]).slice(0, 4);
    const pl = (ks, top) => ks.length ? ks.map(k => `<li>${esc(OV_META[k].name)} <b>${val(k)}</b> <span class="m">(${top ? '상위' : '하위'} ${Math.max(1, Math.round((top ? 1 - P[k] : P[k]) * 100))}%)</span></li>`).join('') : '<li class="m">없음</li>';
    const hits = r.si < 0 ? [] : polHits(me, P, f);
    const sig = r.si < 0 ? '<p class="m">전국은 비교 대상이 없어 검토 신호를 내지 않습니다.</p>'
      : hits.length ? `<ul>${hits.map(([nm, , , txt]) => `<li><b>${esc(nm)}</b>: ${esc(txt(me, P, f))}</li>`).join('')}</ul>` : '<p class="m">조건에 맞는 신호가 없습니다. 신호가 없다는 것이 문제가 없다는 뜻은 아닙니다.</p>';
    const ind = (IND.areas || []).map(a => OV.filter(([k]) => OV_META[k].area === a).map(([k, nm, fm]) =>
      `<tr><td>${esc(a)}</td><td>${esc(nm)}</td><td class="c">${esc(OV_META[k].tier)}</td><td class="n">${val(k)}</td><td class="n">${P[k] == null ? '-' : Math.round(P[k] * 100)}</td><td class="n">${median(k) == null ? '-' : fm(median(k))}</td><td class="n">${(natP || me)[k] == null ? '-' : fm((natP || me)[k])}</td></tr>`).join('')).join('');
    const pol = polRows(f, polFacts({ si: -1, gi: -1 })).map(x => `<tr><td>${esc(x[0])}</td><td class="n">${esc(x[1])}</td><td class="n">${esc(x[2])}</td><td class="m">${esc(x[3])}</td></tr>`).join('');
    const url = 'https://ms1238.github.io/korea-lodging-dashboard-/' + (r.si < 0 ? '' : '#r=' + regKey(r));  // 읽기 쉽게 한글 그대로
    const types = state.types.size < T.length ? `선택 업종 ${state.types.size}개` : '전체 업종';
    return `<div class="rp-head"><p class="rp-eye">숙박관광 대시보드 · 지역 진단 리포트</p><h1>${esc(regLabel(r))}${declBadge(r)}</h1>
      <p class="m">자료 기준 ${esc(meta.updated)} · ${types} · 영업 중인 숙소 기준 · 백분위 비교 대상: ${esc(peerLevel ? peerName : '없음(전국)')}</p>
      ${(l => l ? `<p><b>지역 유형</b> ${esc(l.title)} (${esc(l.sub)})${l.own ? ` · ${esc(l.own)}` : ''}</p>` : '')(typeLine(r))}</div>
      <div class="rp-tiles">${tiles}</div>
      <div class="rp-two"><div><h2>두드러지게 높은 지표</h2><ul>${pl(hi, true)}</ul></div><div><h2>두드러지게 낮은 지표</h2><ul>${pl(lo, false)}</ul></div></div>
      <p class="m">비교 대상 중 상위·하위 20% 안에 드는 지표입니다. 값이 크다고 좋거나 작다고 나쁜 것이 아니며, 정책 목적에 따라 해석하세요.</p>
      <h2>정책 검토 신호</h2>${sig}
      <p class="m">지표 조합이 대시보드의 조건(정책 맥락 탭에 공개)에 맞을 때 띄우는 신호이며 정책 결론이 아닙니다.</p>
      <h2>규제·지정 현황과 노후 숙박</h2><table><thead><tr><th>항목</th><th>이 지역</th><th>전국</th><th>출처·기준</th></tr></thead><tbody>${pol}</tbody></table>
      <div class="rp-break"></div>
      <h2>영역별 지표</h2><table><thead><tr><th>영역</th><th>지표</th><th>신뢰</th><th>값</th><th>백분위</th><th>${esc(peerLevel ? peerName : '')} 중위</th><th>전국</th></tr></thead><tbody>${ind}</tbody></table>
      ${repAgeHTML(r)}
      <div class="rp-foot"><p><b>신뢰 수준</b> ${Object.entries(IND.tiers).map(([k, v]) => `${k} = ${esc(v)}`).join(' · ')}</p>
        <p><b>자료</b> 행정안전부 숙박 인허가(매일), 한국관광공사 한국관광데이터랩(방문자·관광수요지수), 행정안전부 주민등록 인구, 국토교통부 도시계획현황·버스정류장, OpenStreetMap, 한국부동산원, VWorld. 지표별 산식은 대시보드 '지역 진단 → 종합 → 지표 정의와 근거'와 코드북에 있습니다.</p>
        <p><b>한계</b> 인허가 신고 기준이라 미신고·공유숙박 플랫폼 전용 숙소는 없습니다. 방문자는 이동통신 기반 연인원이라 숙박객 수가 아니며, 가동률·가격 자료는 없습니다. 거리는 직선거리입니다. 국가승인통계가 아니라 행정자료를 가공한 분석 결과입니다.</p>
        <p><b>인용</b> ms1238 (${meta.updated.slice(0, 4)}). 숙박관광 대시보드: 지역 진단 리포트 – ${esc(regLabel(r))}. ${esc(url)} (자료 기준 ${meta.updated.slice(0, 10)}).</p></div>`;
  }
  function openReport() {
    const r = unionOn() ? null : curReg();
    if (!r) { alert('합쳐 보기 중에는 리포트를 만들 수 없습니다. 상단에서 지역 하나를 고르세요.'); return; }
    $('rep-body').innerHTML = reportHTML(r);
    $('report').hidden = false; document.body.classList.add('rep-open'); $('rep-print').focus();
  }
  const closeReport = () => { $('report').hidden = true; document.body.classList.remove('rep-open'); };
  document.addEventListener('click', e => { if (e.target.closest('[data-report]')) openReport(); });
  $('rep-close').onclick = closeReport;
  addEventListener('keydown', e => { if (e.key === 'Escape' && !$('report').hidden) closeReport(); });
  $('rep-print').onclick = () => print();  // 열려 있으면 print CSS가 리포트만 인쇄

  /* ---------- 데이터·방법: 공식 통계 대조, 데이터 품질, 인용 ---------- */
  function roomCovText() {  // 업종별 기재율(meta.room_cov)을 영업 시설 수로 가중해 업종대분류별로
    const cov = meta.room_cov || [], n = T.map(() => 0);
    if (!cov.length) return '-';
    for (const c of cube) if (c[3] === 0) n[c[2]] += c[5];
    return CATS.map((nm, ci) => { const ts = T.map((_, i) => i).filter(i => catOf[i] === ci), w = ts.reduce((a, i) => a + n[i], 0);
      return w ? `${nm} ${Math.round(ts.reduce((a, i) => a + (cov[i] || 0) * n[i], 0) / w * 100)}%` : null; }).filter(Boolean).join(' · ');
  }
  (function renderMethod() {
    const v = meta.valid;
    $('valid-body').innerHTML = v && v.rows && v.rows.length
      ? `<p class="sub" style="margin-bottom:8px">${esc(v.table)}(${esc(v.date)} 기준)의 시도별 관광숙박업 업체·객실 수와, 같은 날 영업·휴업 중이던 인허가 기록의 관광숙박업을 비교합니다. 객실은 인허가 기록에 적힌 값의 합(빈 값은 0)입니다.</p>`
        + '<div class="tablewrap"><table><thead><tr><th style="text-align:left">시도</th><th>공식 업체</th><th>인허가 기록</th><th>비율</th><th>공식 객실</th><th>인허가 객실</th><th>비율</th></tr></thead><tbody>'
        + v.rows.map(([nm, a, b, c, d]) => `<tr${nm === '합계' ? ' class="sum"' : ''}><td style="text-align:left">${esc(nm)}</td><td>${fmt(a)}</td><td>${fmt(b)}</td><td>${a ? (b / a * 100).toFixed(0) + '%' : '·'}</td><td>${c == null ? '·' : fmt(c)}</td><td>${fmt(d)}</td><td>${c ? (d / c * 100).toFixed(0) + '%' : '·'}</td></tr>`).join('')
        + '</tbody></table></div>'
        + (v.types && v.types.length ? '<h4 style="margin:14px 0 6px">세부 업종별 (전국)</h4><div class="tablewrap"><table><thead><tr><th style="text-align:left">업종</th><th>공식 업체</th><th>인허가 기록</th><th>비율</th><th>공식 객실</th><th>인허가 객실</th><th>비율</th></tr></thead><tbody>'
          + v.types.filter(x => x[1] || x[2]).map(([nm, a, b, c, d]) => `<tr><td style="text-align:left">${esc(nm)}</td><td>${a ? fmt(a) : '·'}</td><td>${fmt(b)}</td><td>${a ? (b / a * 100).toFixed(0) + '%' : '·'}</td><td>${c ? fmt(c) : '·'}</td><td>${fmt(d)}</td><td>${c ? (d / c * 100).toFixed(0) + '%' : '·'}</td></tr>`).join('') + '</tbody></table></div>' : '')
        + '<p class="note">비율 = 인허가 기록 ÷ 공식 통계. 업체 수가 100%를 넘으면 인허가 쪽에 폐업 반영이 늦거나 업종 분류가 다른 기록이, 모자라면 인허가 쪽 누락이 있다는 신호입니다. 인허가 객실은 신고된 값만 더해(빈 칸은 0) 공식 객실보다 작게 나옵니다. 공식 통계의 광주·전남은 전남광주통합특별시로 합쳤습니다. 공식 통계는 지자체 제출 자료라 같은 날짜라도 집계 시점이 조금 다를 수 있습니다.</p>'
      : '<p>공식 통계(문화체육관광부 「전국 관광숙박시설 현황」 시도별 업체·객실 수)와의 대조표가 여기에 나옵니다. 아직 그 자료를 받지 못했습니다.</p>'
        + '<p class="note">다른 업종(숙박업·농어촌민박업 등)은 인허가 데이터와 독립된 시도별 공식 집계를 공개 API로 찾지 못해 대조하지 않습니다. 통계청 전국사업체조사(숙박업)는 사업체 단위라 인허가 건수와 개념이 다릅니다.</p>';
    const raw = meta.counts ? Object.values(meta.counts.raw).reduce((a, b) => a + b, 0) : 0, kept = meta.counts ? meta.counts.kept : 0;
    const q = [
      ['인허가 원자료(8종 API)', fmt(raw) + '건', '행정안전부 인허가 데이터, 오늘 받은 전체'],
      ['중복으로 뺀 기록', fmt(meta.dedupe ? meta.dedupe.removed : 0) + '건', '같은 주소·비슷한 이름의 숙박업 기록과 관광숙박업 기록 중 숙박업 쪽'],
      ['좌표가 없어 뺀 야영장', fmt(meta.coords ? meta.coords.dropped_campgrounds : 0) + '건', ''],
      ['시군구를 읽지 못해 뺀 기록', fmt(meta.unknown_region || 0) + '건', '주소에서 행정구역을 알 수 없음'],
      ['대시보드에 남은 시설', fmt(kept) + '건', '영업·휴업·폐업 모두'],
      ['위치근사(동 중앙값 좌표)', `${fmt(meta.coords ? meta.coords.filled_from_dong : 0)}건 (${kept ? ((meta.coords.filled_from_dong / kept) * 100).toFixed(1) : 0}%)`, '원자료 좌표가 없어 같은 동 시설들의 중앙값 위치를 넣음'],
      ['좌표 없음', fmt(meta.coords ? meta.coords.no_coords : 0) + '건', '같은 동 시설도 없어 지도·반경 분석에서 빠짐'],
      ['객실 수 기재율(영업 시설)', roomCovText(), '업종대분류별, 객실 칸에 값이 있는 영업 시설의 비율. 관광펜션업·야영장업은 원자료에 객실 칸이 없음'],
    ];
    $('quality-table').innerHTML = '<thead><tr><th style="text-align:left">항목</th><th>값</th><th style="text-align:left">설명</th></tr></thead><tbody>'
      + q.map(x => `<tr><td style="text-align:left">${esc(x[0])}</td><td>${esc(x[1])}</td><td style="text-align:left;white-space:normal;color:var(--muted)">${esc(x[2])}</td></tr>`).join('') + '</tbody>';
    $('cite-text').textContent = `ms1238 (${meta.updated.slice(0, 4)}). 전국 숙박시설 현황 대시보드 [데이터셋]. https://ms1238.github.io/korea-lodging-dashboard-/ (자료 기준 ${meta.updated.slice(0, 10)}, 접속일 YYYY-MM-DD). 원자료: 행정안전부 숙박 인허가 데이터 외.`;
  })();

  /* ---------- 행사 수용력: 기준 지점 반경 안 객실(보정) × 가용 비율 vs 방문객 × 숙박 비율 ÷ 객실당 인원 ---------- */
  const EV_R = [1, 3, 5, 10, 20, 30];  // km
  let evPoint = null, evPicking = false, evTok = 0, evKey = '';
  function evRooms(r) {  // 신고 객실(업종 99.9백분위로 자름), 없으면 업종 중앙값. 펜션·야영장은 객실 칸이 없어 0 (축제 탭도 씀)
    const rr = meta.room_rule || { med: [], cap: [] }, t = r[2], v = r[16];
    return v > 0 ? Math.min(v, rr.cap[t] ?? v) : rr.med[t] || 0;
  }
  function evPlaces() {  // [이름, lat, lon]: 고른 지역의 중심, 그 지역의 축제·관광지
    const r = curReg(), inR = (si, gi) => r.si >= 0 && inReg(r, si, gi), opts = [];
    if (r.si >= 0) { const c = r.gi >= 0 ? S[r.si].sggc[r.gi] : S[r.si].c; if (c) opts.push(['지역', `${regLabel(r)} 중심`, c[0], c[1]]); }
    if (FEST) for (const f of FEST.f) if (inR(f[3], f[4])) opts.push(['축제', f[2], f[0], f[1]]);
    if (TRR) for (const t of TRR.t) if (inR(t[4], t[5])) opts.push([t[3] ? '관광단지' : '관광지', t[2], t[0], t[1]]);
    return opts;
  }
  async function renderEvent() {
    if (tab !== 'event') return;
    const r = curReg(), key = regKey(r) + (FEST ? 'f' : '') + (TRR ? 't' : '');
    if (key !== evKey) {  // 지역(또는 축제·관광지 자료)이 바뀌면 목록을 다시
      evKey = key;
      const opts = evPlaces(), groups = [...new Set(opts.map(o => o[0]))];
      $('ev-place').innerHTML = (evPoint && evPoint[3] ? `<option value="pick">${esc(evPoint[2])}</option>` : '')
        + groups.map(g => `<optgroup label="${esc(g)}">${opts.map((o, i) => o[0] === g ? `<option value="${i}">${esc(o[1])}</option>` : '').join('')}</optgroup>`).join('');
      $('ev-place').dataset.opts = JSON.stringify(opts);
      if (!evPoint || !evPoint[3]) evPoint = opts.length ? [opts[0][2], opts[0][3], opts[0][1], false] : null;
    }
    const num = id => Math.max(0, +$(id).value || 0), vis = num('ev-vis'), stay = num('ev-stay') / 100, ppr = Math.max(1, num('ev-ppr')), avail = num('ev-avail') / 100;
    if (!evPoint) { $('ev-kpis').innerHTML = ''; $('ev-table').innerHTML = ''; $('ev-note').textContent = '광역이나 기초를 고르거나, 지도에서 지점을 고르세요.'; csvSet('ev-table', [], []); return; }
    const [lat, lon, name] = evPoint, kx = 111.32 * Math.cos(lat * Math.PI / 180), maxR = EV_R.at(-1), tok = ++evTok;
    const near = S.map((_, si) => si).filter(si => S[si].sggc.some(c => c && Math.hypot((c[0] - lat) * 110.95, (c[1] - lon) * kx) < maxR + 45));
    const det = await Promise.all(near.map(loadDetail));
    if (tok !== evTok) return;
    const acc = EV_R.map(() => ({ n: 0, rooms: 0 }));
    let noRoom = 0;
    for (const d of det) for (const x of d.rows) {
      if (x[0] == null || x[6] !== 0 || !state.types.has(x[2])) continue;
      const d2 = ((x[0] - lat) * 110.95) ** 2 + ((x[1] - lon) * kx) ** 2;
      if (d2 > maxR * maxR) continue;
      const rm = evRooms(x); if (!rm) noRoom++;
      EV_R.forEach((km, k) => { if (d2 <= km * km) { acc[k].n++; acc[k].rooms += rm; } });
    }
    const need = vis * stay / ppr, k10 = EV_R.indexOf(10), enough = EV_R.findIndex((_, k) => acc[k].rooms * avail >= need);
    $('ev-sub').textContent = `${name} 기준 · ${state.types.size < T.length ? '선택한 업종 · ' : ''}영업 중인 숙소 · 직선거리`;
    $('ev-kpis').innerHTML = [
      [fmt(Math.round(need)) + '실', `필요 객실 (방문객 ${fmt(vis)}명 × ${Math.round(stay * 100)}% ÷ ${ppr}명)`],
      [fmt(Math.round(acc[k10].rooms * avail)) + '실', `반경 10km 행사 가용 객실 (전체 ${fmt(Math.round(acc[k10].rooms))}실의 ${Math.round(avail * 100)}%)`],
      [need === 0 ? '-' : enough >= 0 ? EV_R[enough] + 'km' : `${maxR}km 밖`, need === 0 ? '방문객·숙박 비율을 넣으세요' : enough >= 0 ? '필요 객실을 채우는 최소 반경' : `${maxR}km 안 객실로도 부족 (최대 ${Math.round(acc.at(-1).rooms * avail / need * 100)}%)`],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${esc(k[1])}</span></div>`).join('');
    const pctOf = k => need ? Math.round(acc[k].rooms * avail / need * 100) : null;
    $('ev-table').innerHTML = '<thead><tr><th>반경</th><th>영업 숙소</th><th>객실(보정)</th><th>행사 가용 객실</th><th>필요 객실 대비</th></tr></thead><tbody>'
      + EV_R.map((km, k) => `<tr${k === enough ? ' class="sum"' : ''}><td>${km}km</td><td>${fmt(acc[k].n)}</td><td>${fmt(Math.round(acc[k].rooms))}</td><td>${fmt(Math.round(acc[k].rooms * avail))}</td><td style="color:${pctOf(k) == null ? '' : pctOf(k) >= 100 ? 'var(--ok)' : 'var(--closed)'}">${pctOf(k) == null ? '-' : pctOf(k) + '%'}</td></tr>`).join('') + '</tbody>';
    $('ev-note').textContent = `객실(보정): 인허가 신고 객실, 비어 있으면 같은 업종의 중앙값, 업종 상위 0.1%를 넘으면 그 값으로 자름. 관광펜션업·야영장업은 원자료에 객실 칸이 없어 0으로 셉니다(${maxR}km 안 ${fmt(noRoom)}곳). `
      + '동 단위 근사 위치의 숙소도 포함합니다. 미신고·공유숙박 숙소, 행사 기간의 기존 예약, 교통편은 반영하지 않으므로 계획의 출발점으로만 쓰세요.';
    csvSet('ev-table', ['기준 지점', '반경(km)', '영업 숙소', '객실(보정)', '행사 가용 객실', '필요 객실', '필요 객실 대비(%)', '가정: 방문객', '숙박 비율(%)', '객실당 인원', '가용 비율(%)'],
      EV_R.map((km, k) => [name, km, acc[k].n, Math.round(acc[k].rooms), Math.round(acc[k].rooms * avail), Math.round(need), pctOf(k) ?? '', vis, Math.round(stay * 100), ppr, Math.round(avail * 100)]));
    drawRings([lat, lon], false, 'event', EV_R);
  }
  $('ev-place').onchange = () => {
    const v = $('ev-place').value;
    if (v !== 'pick') { const o = JSON.parse($('ev-place').dataset.opts || '[]')[+v]; if (o) evPoint = [o[2], o[3], o[1], false]; }
    renderEvent(); if (evPoint) drawRings([evPoint[0], evPoint[1]], true, 'event', EV_R);
  };
  ['ev-vis', 'ev-stay', 'ev-ppr', 'ev-avail'].forEach(id => { $(id).oninput = renderEvent; });
  $('ev-pick').onclick = () => {
    if (!mapReady) { alert('지도를 불러오지 못해 지점을 고를 수 없습니다. 목록에서 고르세요.'); return; }
    evPicking = !evPicking; $('ev-pick').setAttribute('aria-pressed', String(evPicking)); map.getCanvas().style.cursor = evPicking ? 'crosshair' : '';
    if (evPicking) $('map-sec').scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  /* ---------- 사업 전후 비교: 시군구별 연도 재고·신생·소멸(패널 CSV와 같은 규칙)과 연간 외지인 ---------- */
  const EFF_Y0 = 2005;
  let effCache = null;
  function effTable() {  // 'si:gi' → {stock, birth, death}[연도 - EFF_Y0], 선택 업종 기준. 폐업일 없는 폐업 기록은 뺌
    const sig = [...state.types].join(',');
    if (effCache && effCache.sig === sig) return effCache.t;
    const n = yNow - EFF_Y0, t = {}, at = (si, gi) => (t[si + ':' + gi] ||= { stock: new Array(n).fill(0), birth: new Array(n).fill(0), death: new Array(n).fill(0) });
    for (const c of cube) {  // 지금 영업·휴업: 인허가 해부터 계속 재고
      if (!state.types.has(c[2]) || c[3] >= 2 || !c[4]) continue;
      const x = at(c[0], c[1]);
      for (let y = Math.max(c[4], EFF_Y0); y < yNow; y++) x.stock[y - EFF_Y0] += c[5];
      if (c[4] >= EFF_Y0 && c[4] < yNow) x.birth[c[4] - EFF_Y0] += c[5];
    }
    for (const c of close) {  // 폐업: 인허가 해부터 폐업 전 해까지 재고, 폐업한 해에 소멸
      if (!state.types.has(c[2]) || !c[4]) continue;
      const x = at(c[0], c[1]);
      for (let y = Math.max(c[4], EFF_Y0); y < Math.min(c[3], yNow); y++) x.stock[y - EFF_Y0] += c[5];
      if (c[4] >= EFF_Y0 && c[4] < yNow && c[3] >= c[4]) x.birth[c[4] - EFF_Y0] += c[5];
      if (c[3] >= EFF_Y0 && c[3] < yNow) x.death[c[3] - EFF_Y0] += c[5];
    }
    effCache = { sig, t };
    return t;
  }
  const effVis = (si, gi, y) => {  // 그해 외지인 방문자 연인원(네 분기가 다 있고 날짜가 다 찬 해만)
    if (!visits || !visits.sgg) return null;
    const ser = (visits.sgg[si] || [])[gi], idx = [1, 2, 3, 4].map(k => visits.q.indexOf(`${y}Q${k}`));
    if (!ser || idx.includes(-1) || idx.reduce((a, i) => a + visits.qdays[i], 0) < 365) return null;
    return idx.every(i => ser[0][i] != null) ? idx.reduce((a, i) => a + ser[0][i], 0) : null;
  };
  function effIdxChart(svg, years, series, base) {  // 지수 꺾은선: 세로축은 값 범위에 맞춤, base 연도에 세로선
    const W = 900, H = 260, L = 48, R = 14, Tp = 14, B = 28, iw = W - L - R, ih = H - Tp - B;
    const all = series.flatMap(s => s.vals).filter(v => v != null), lo = Math.min(100, ...all), hi = Math.max(100, ...all), pad = (hi - lo) * .1 || 5;
    const y0 = Math.floor((lo - pad) / 5) * 5, y1 = Math.ceil((hi + pad) / 5) * 5, X = i => L + (years.length < 2 ? iw / 2 : i / (years.length - 1) * iw), Y = v => Tp + ih - (v - y0) / (y1 - y0) * ih;
    const step = Math.max(5, Math.ceil((y1 - y0) / 6 / 5) * 5);
    let s = '';
    for (let v = y0; v <= y1; v += step) s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`;
    const bi = years.indexOf(base);
    if (bi >= 0) s += `<line x1="${X(bi)}" x2="${X(bi)}" y1="${Tp}" y2="${Tp + ih}" stroke="var(--muted)" stroke-dasharray="4 4"/><text x="${X(bi) + 4}" y="${Tp + 10}" fill="var(--muted)">사업 시작</text>`;
    years.forEach((y, i) => { s += `<text x="${X(i)}" y="${H - 8}" text-anchor="middle">${y}</text>`; });
    for (const se of series) {
      let d = ''; se.vals.forEach((v, i) => { if (v != null) d += (d && se.vals[i - 1] != null ? 'L' : 'M') + `${X(i)},${Y(v)}`; });
      s += `<path d="${d}" fill="none" stroke="${se.color}" stroke-width="2.4"/>` + se.vals.map((v, i) => v == null ? '' : `<circle cx="${X(i)}" cy="${Y(v)}" r="3" fill="${se.color}"><title>${esc(se.name)} ${years[i]}: ${v.toFixed(1)}</title></circle>`).join('');
    }
    svg.innerHTML = s;
  }
  function renderEffect() {
    if (tab !== 'effect') return;
    const last = yNow - 1, span = +$('eff-span').value;
    if (!$('eff-year').options.length) { for (let y = last; y >= EFF_Y0 + 3; y--) $('eff-year').add(new Option(y + '년', y)); $('eff-year').value = String(yNow - 4); }
    const base = +$('eff-year').value, who = $('eff-who').value, ctrl = $('eff-ctrl').value;
    // 대상: 시군구 목록(si, gi)
    const sggOf = r => r.si < 0 ? [] : (gisOf(r) || S[r.si].sgg.map((_, gi) => gi)).map(gi => [r.si, gi]);
    const regs = who === 'cmp' ? state.cmp : unionOn() ? [] : [curReg()];
    const treat = regs.flatMap(sggOf), tset = new Set(treat.map(([si, gi]) => si + ':' + gi));
    const msg = m => { $('eff-kpis').innerHTML = ''; $('eff-chart').innerHTML = ''; $('eff-legend').innerHTML = ''; $('eff-table').innerHTML = ''; $('eff-note').textContent = m; csvSet('eff-table', [], []); };
    if (!treat.length) return msg(who === 'cmp' ? "비교 목록이 비어 있습니다. 상단에서 지역을 고르고 '＋ 비교에 추가'로 사업 대상 지역을 담으세요." : '광역이나 기초를 고르세요(전국은 비교 집단이 없습니다).');
    const t0 = typOf(regs[0]), sid = treat[0][0];
    const ctrlOk = (si, gi) => !tset.has(si + ':' + gi) && (ctrl === 'all' || (ctrl === 'sido' && si === sid) || (ctrl === 'decl' && (S[si].decl || [])[gi] === 1) || (ctrl === 'type' && t0 != null && (S[si].typ || [])[gi] === t0));
    if (ctrl === 'type' && t0 == null) return msg('같은 유형 비교는 기초 지역 하나를 골랐을 때만 됩니다. 다른 비교 집단을 고르세요.');
    const control = S.flatMap((sd, si) => sd.sgg.map((_, gi) => [si, gi])).filter(([si, gi]) => ctrlOk(si, gi));
    if (control.length < 3) return msg('비교 집단이 3곳 미만이라 비교하지 않습니다. 다른 비교 집단을 고르세요.');
    const tb = effTable(), sum = (set, k, y) => set.reduce((a, [si, gi]) => a + ((tb[si + ':' + gi] || {})[k]?.[y - EFF_Y0] || 0), 0);
    const visSum = (set, y) => { let a = 0; for (const [si, gi] of set) { const v = effVis(si, gi, y); if (v == null) return null; a += v; } return a; };
    const yA = Math.max(EFF_Y0, base - 1 - span), yB = Math.min(last, base - 1 + span), years = []; for (let y = yA; y <= yB; y++) years.push(y);
    const idx = set => { const b = sum(set, 'stock', base - 1); return years.map(y => b ? sum(set, 'stock', y) / b * 100 : null); };
    const rate = (set, k, ys) => { const a = ys.reduce((p, y) => p + sum(set, 'stock', y) + sum(set, 'death', y), 0); return a ? ys.reduce((p, y) => p + sum(set, k, y), 0) / a : null; };
    const growth = (set, y1, y2) => { const a = sum(set, 'stock', y1), b = sum(set, 'stock', y2); return a ? b / a - 1 : null; };
    const vgrowth = (set, y1, y2) => { const a = visSum(set, y1), b = visSum(set, y2); return a && b != null ? b / a - 1 : null; };
    const pre = [], post = []; for (let y = base - span; y <= base - 1; y++) if (y >= EFF_Y0) pre.push(y); for (let y = base; y <= Math.min(last, base + span - 1); y++) post.push(y);
    const tName = who === 'cmp' ? `대상 ${regs.length}곳` : regLabel(regs[0]), cName = { type: `같은 유형(${t0 != null ? TYP.types[t0].name : ''})`, sido: `${S[sid].name}의 다른 시군구`, decl: '인구감소지역', all: '전국 시군구' }[ctrl] + ` ${control.length}곳`;
    const short = post.length < span;
    const rows = [  // [지표, 사업 전 대상, 사업 전 비교, 사업 후 대상, 사업 후 비교, 형식]
      ['숙소 재고 증가율', growth(treat, base - 1 - span, base - 1), growth(control, base - 1 - span, base - 1), growth(treat, base - 1, base - 1 + post.length), growth(control, base - 1, base - 1 + post.length), 'pct'],
      ['연평균 신생률', rate(treat, 'birth', pre), rate(control, 'birth', pre), rate(treat, 'birth', post), rate(control, 'birth', post), 'rate'],
      ['연평균 소멸률', rate(treat, 'death', pre), rate(control, 'death', pre), rate(treat, 'death', post), rate(control, 'death', post), 'rate'],
      ['외지인 방문자 연인원 증가율', vgrowth(treat, base - 1 - span, base - 1), vgrowth(control, base - 1 - span, base - 1), vgrowth(treat, base - 1, base - 1 + post.length), vgrowth(control, base - 1, base - 1 + post.length), 'pct'],
    ];
    const did = x => [x[1], x[2], x[3], x[4]].some(v => v == null) ? null : (x[3] - x[4]) - (x[1] - x[2]);
    const pp = v => v == null ? '-' : `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}%`, ppp = v => v == null ? '-' : `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}%p`;
    $('eff-sub').textContent = `${tName} vs ${cName} · 사업 시작 ${base}년 · 전후 ${span}년${short ? `(사업 후는 ${post.length}년만 자료 있음)` : ''} · ${state.types.size < T.length ? '선택 업종' : '전체 업종'}`;
    if (!post.length) return msg(`${base}년 이후 다 끝난 해가 없어 사업 후를 볼 수 없습니다. 더 이른 연도를 고르세요.`);
    const d0 = did(rows[0]);
    $('eff-kpis').innerHTML = [
      [pp(rows[0][3]), `사업 후 ${post.length}년 숙소 증가율 · ${tName}`],
      [pp(rows[0][4]), `같은 기간 비교 집단`],
      [ppp(d0), '이중차분(사업 후 차이 − 사업 전 차이)'],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${esc(k[1])}</span></div>`).join('');
    const ser = [{ name: tName, color: 'var(--c0)', vals: idx(treat) }, { name: cName, color: 'var(--c3)', vals: idx(control) }];
    $('eff-legend').innerHTML = ser.map(x => `<span><i style="background:${x.color}"></i>${esc(x.name)}</span>`).join('');
    effIdxChart($('eff-chart'), years, ser, base);
    $('eff-table').innerHTML = '<thead><tr><th style="text-align:left">지표</th><th>사업 전 대상</th><th>사업 전 비교</th><th>사업 후 대상</th><th>사업 후 비교</th><th>이중차분</th></tr></thead><tbody>'
      + rows.map(x => { const f = x[5] === 'rate' ? (v => v == null ? '-' : (v * 100).toFixed(1) + '%') : pp;
        return `<tr><td style="text-align:left">${esc(x[0])}</td><td>${f(x[1])}</td><td>${f(x[2])}</td><td>${f(x[3])}</td><td>${f(x[4])}</td><td><b>${ppp(did(x))}</b></td></tr>`; }).join('') + '</tbody>';
    const preGap = rows[0][1] != null && rows[0][2] != null ? rows[0][1] - rows[0][2] : null;
    $('eff-note').textContent = `사업 전 = ${pre[0]}~${pre.at(-1)}년, 사업 후 = ${post[0]}~${post.at(-1)}년. 증가율은 사업 전 ${base - 1 - span}년 말→${base - 1}년 말, 사업 후 ${base - 1}년 말→${base - 1 + post.length}년 말. `
      + '신생률·소멸률 = 신규·폐업 ÷ 그해 활동 숙소(통계청 기업생멸 정의). 이중차분은 사업 후 대상·비교의 차이에서 사업 전 차이를 뺀 값으로, 두 집단이 사업이 없었다면 같은 흐름이었을 것이라는 가정 아래에서만 사업의 영향을 가리킵니다. '
      + (preGap != null && Math.abs(preGap) > .05 ? `사업 전에도 증가율 차이가 ${ppp(preGap)}로 커서 이 가정이 약합니다. ` : '')
      + '같은 기간의 다른 정책·경기·행정구역 변경·자료 누락도 결과에 섞입니다. 외지인 방문자는 2018년부터 있습니다.';
    csvSet('eff-table', ['연도', `${tName} 연말 숙소`, `${cName} 연말 숙소`, `${tName} 지수(${base - 1}=100)`, `${cName} 지수`, `${tName} 신규`, `${tName} 폐업`, `${cName} 신규`, `${cName} 폐업`, `${tName} 외지인`, `${cName} 외지인`],
      years.map((y, i) => [y, sum(treat, 'stock', y), sum(control, 'stock', y), ser[0].vals[i] == null ? '' : +ser[0].vals[i].toFixed(2), ser[1].vals[i] == null ? '' : +ser[1].vals[i].toFixed(2),
        sum(treat, 'birth', y), sum(treat, 'death', y), sum(control, 'birth', y), sum(control, 'death', y), visSum(treat, y) ?? '', visSum(control, y) ?? '']));
  }
  ['eff-who', 'eff-year', 'eff-span', 'eff-ctrl'].forEach(id => { $(id).onchange = renderEffect; });

  /* ---------- 민박과 지가: scripts/minbak_land.py가 만든 site/minbak_land.json (손으로 갱신, 지역 선택과 무관) ---------- */
  let LF, lfPair = 0, lfReg = '서울';  // LF: undefined = 아직 안 받음, 0 = 받는 중, null = 실패
  function lfChart(svg, tip, labels, series, mark, unit) {  // 부호 있는 꺾은선: 0선, mark 앞에 세로 점선, band = 신뢰구간
    const W = 900, H = +svg.getAttribute('viewBox').split(' ')[3], L = 52, R = 14, Tp = 14, B = 26, iw = W - L - R, ih = H - Tp - B, n = labels.length, bw = iw / n;
    const all = series.flatMap(s => [...s.vals, ...(s.band || []).flat()]).filter(v => v != null);
    let lo = Math.min(0, ...all), hi = Math.max(0, ...all);
    const step = [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10].find(s => (hi - lo) / s <= 6) || 20;
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const X = i => L + i * bw + bw / 2, Y = v => Tp + (hi - v) / (hi - lo) * ih, nd = step < 1 ? (step < .25 ? 1 : 2) : 0;
    let s = '';
    for (let v = lo; v <= hi + 1e-9; v += step) s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"${Math.abs(v) < 1e-9 ? ' stroke="var(--muted)"' : ''}/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${unit(+v.toFixed(nd))}</text>`;
    if (mark > 0) s += `<line x1="${L + mark * bw}" x2="${L + mark * bw}" y1="${Tp}" y2="${Tp + ih}" stroke="var(--muted)" stroke-dasharray="4 4"/><text x="${L + mark * bw + 4}" y="${Tp + 10}">엔데믹 이후</text>`;
    labels.forEach((l, i) => { s += `<text x="${X(i)}" y="${H - 8}" text-anchor="middle">${esc(l)}</text>`; });
    for (const se of series) {
      if (se.band) s += `<polygon points="${[...se.band.map((b, i) => `${X(i)},${Y(b[1])}`), ...se.band.map((b, i) => `${X(i)},${Y(b[0])}`).reverse()].join(' ')}" fill="${se.color}" fill-opacity=".14"/>`;
      let d = ''; se.vals.forEach((v, i) => { if (v != null) d += (d && se.vals[i - 1] != null ? 'L' : 'M') + `${X(i)},${Y(v)}`; });
      s += `<path d="${d}" fill="none" stroke="${se.color}" stroke-width="2.4"/>` + se.vals.map((v, i) => v == null ? '' : `<circle cx="${X(i)}" cy="${Y(v)}" r="3" fill="${se.color}"/>`).join('');
    }
    labels.forEach((_, i) => { s += `<rect data-i="${i}" x="${L + i * bw}" y="${Tp}" width="${bw}" height="${ih}" fill="transparent"/>`; });
    svg.innerHTML = s;
    attachTip(svg, tip, i => `<b>${esc(labels[i])}</b><br>` + series.map(se => `<span class="sw" style="background:${se.color}"></span>${esc(se.name)} ${se.vals[i] == null ? '자료 없음' : unit(se.vals[i])}${se.band ? ` (95% 구간 ${unit(se.band[i][0])} ~ ${unit(se.band[i][1])})` : ''}`).join('<br>'));
  }
  function renderLand() {
    if (tab !== 'landfx') return;
    if (LF === undefined) { LF = 0; fetch(V ? `minbak_land.json?v=${V}` : 'minbak_land.json').then(r => r.ok ? r.json() : null).catch(() => null).then(j => { LF = j; renderLand(); }); return; }
    if (LF === 0) return;
    if (!LF) { $('lf-sub').textContent = '분석 자료(minbak_land.json)를 불러오지 못했습니다.'; return; }
    const P = LF.pairs, Y = LF.years, pn = LF.panel, sg = LF.sgg, nat = LF.national;
    const sg1 = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`, pctS = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`, pp = v => sg1(v) + '%p';
    const tp = (t, p) => `t=${t.toFixed(2)}, p=${p < .001 ? '<0.001' : p.toFixed(3)}`, star = p => p < .01 ? '***' : p < .05 ? '**' : p < .1 ? '*' : '';
    $('lf-sub').textContent = `민박(외국인관광 도시민박·농어촌민박) 증가가 지가변동률과 임대료를 끌어올렸는지, 방문자가 그 사이를 잇는지 봅니다. 지가: 한국부동산원 (연) 지역별 지가변동률 ${Y[0]}~${Y.at(-1)}년(법정동·시군구) · 민박: 인허가 자료의 연말 영업 재고 · 방문자: 한국관광공사 데이터랩 시군구 외지인+외국인${LF.rent ? ` · 임대료: 전월세 실거래(서울은 서울 열린데이터광장, 그 밖은 국토교통부)` : ''}. 지역을 고르는 것과 무관한 고정 분석입니다(${LF.made} 기준).`;
    const RT = LF.rent, LOW = '저층 주거(단독다가구+연립다세대)', rk = RT && (RT.regions['전국'] ? '전국' : '서울'), rm = RT && RT.regions[rk].specs[LOW];
    $('lf-kpis').innerHTML = [
      [`${fmt(nat['외도민'][0])} → ${fmt(nat['외도민'][1])}곳`, `외국인관광 도시민박 연말 영업, 2021→2025 (2026년 ${fmt(nat['외도민'][2])}곳)`],
      [pp(pn.cdid[0]) + star(pn.cdid[3]), `민박 로그 1 증가(약 2.7배)당 2022~2025 연 지가변동률, 같은 시군구 안 비교 (${tp(pn.cdid[2], pn.cdid[3])})`],
      rm ? [`${sg1(rm[0])}%` + star(rm[3]), `${rk} 단독다가구·연립다세대 ㎡당 임대료, 외도민 로그 1 증가당 2022~2025 (${tp(rm[2], rm[3])})`
        + (rk === '서울' ? `, 95% 상한 ${sg1(rm[0] + 1.96 * rm[1])}%` : `. 지역별 ${Object.entries(RT.regions).filter(([k]) => k !== rk).map(([k, v]) => `${k} ${sg1(v.specs[LOW][0])}%${star(v.specs[LOW][3])}`).join(' · ')}`)]
        : [`${fmt(nat['농어촌'][0])} → ${fmt(nat['농어촌'][1])}곳`, `농어촌민박 연말 영업, 2021→2025 (2026년 ${fmt(nat['농어촌'][2])}곳)`],
      [`${sg1(sg.med.ab)}%p`, `방문자를 거친 간접효과 (95% 구간 ${sg1(sg.med.ab_ci[0])} ~ ${sg1(sg.med.ab_ci[1])}, 시군구 ${sg.med.n}곳): 0을 포함해 매개 없음`],
    ].map(k => `<div class="kpi"><b>${k[0]}</b><span>${esc(k[1])}</span></div>`).join('');
    const selHead = ['구분', '업종', '시군구', '처리 동', '처리 민박 2021→2025(2026)', '시군구 외지인 22→25', '대조 동', '대조 민박 2021→2025(2026)', '사전 경로 차이(RMSE, %p)', '같은 지가 값을 쓰는 동'];
    const selRows = P.map(p => [p.grp, p.kind, `${p.sido} ${p.sgg}`, p.treat, `${p.tn[0]}→${p.tn[1]} (${p.tn[2]})`, pctS(p.dom_g), p.ctrl, `${p.cn[0]}→${p.cn[1]} (${p.cn[2]})`, p.pre_rmse.toFixed(2), p.shared.join('·') || '-']);
    $('lf-sel').innerHTML = `<thead><tr>${selHead.map((h, i) => `<th${i < 4 || i === 6 || i === 9 ? ' style="text-align:left"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>`
      + selRows.map(r => `<tr>${r.map((c, i) => `<td${i < 4 || i === 6 || i === 9 ? ' style="text-align:left"' : ''}>${i === 3 ? `<b>${esc(c)}</b>` : esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody>';
    csvSet('lf-sel', selHead, selRows);
    lfPair = Math.min(lfPair, P.length - 1);
    $('lf-pair').innerHTML = P.map((p, i) => `<button type="button" data-v="${i}" aria-pressed="${i === lfPair}">${esc(p.grp.replace(/\d$/, ''))} ${esc(p.treat)}</button>`).join('');
    const p = P[lfPair], mk = Y.indexOf(2022);
    $('lf-pair-title').textContent = `${p.sido} ${p.sgg} ${p.treat}(처리) vs ${p.ctrl}(대조): 연간 지가변동률`;
    const ser = [{ name: `${p.treat} (민박 ${p.tn[0]}→${p.tn[1]})`, color: 'var(--c0)', vals: p.tl }, { name: `${p.ctrl} (민박 ${p.cn[0]}→${p.cn[1]})`, color: 'var(--c3)', vals: p.cl }];
    $('lf-legend').innerHTML = ser.map(x => `<span><i style="background:${x.color}"></i>${esc(x.name)}</span>`).join('');
    lfChart($('lf-chart'), $('lf-tip'), Y.map(String), ser, mk, v => v.toFixed(Math.abs(v) < 10 ? 2 : 1).replace(/\.?0+$/, '') + '%');
    $('lf-pair-note').textContent = `누적 지가 상승: 2018~2021년 ${p.treat} ${pctS(p.t_pre)} · ${p.ctrl} ${pctS(p.c_pre)} → 2022~2025년 ${p.treat} ${pctS(p.t_cum)} · ${p.ctrl} ${pctS(p.c_cum)}. `
      + `이중차분 ${pp(p.did)}/년 (${tp(p.did_t, p.did_p)}, 사전·사후 각 4년이라 검정력이 낮음).` + (p.shared.length ? ` ${p.treat}의 지가는 ${p.shared.join('·')}와 같은 값입니다(한국부동산원이 표본이 적은 동을 묶어 산정).` : '');
    const didHead = ['구분', '처리 동', '대조 동', '처리 2018~21 누적', '대조 2018~21 누적', '처리 2022~25 누적', '대조 2022~25 누적', '이중차분(%p/년)', 't', 'p'];
    const didRows = P.map(q => [q.grp, q.treat, q.ctrl, pctS(q.t_pre), pctS(q.c_pre), pctS(q.t_cum), pctS(q.c_cum), pp(q.did) + star(q.did_p), q.did_t.toFixed(2), q.did_p.toFixed(3)]);
    didRows.push(['6쌍 평균', '', '', '', '', '', '', pp(LF.pooled[0]) + star(LF.pooled[2]), LF.pooled[1].toFixed(2), LF.pooled[2].toFixed(3)]);
    $('lf-did').innerHTML = `<thead><tr>${didHead.map((h, i) => `<th${i < 3 ? ' style="text-align:left"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>`
      + didRows.map((r, j) => `<tr${j === didRows.length - 1 ? ' style="font-weight:700"' : ''}>${r.map((c, i) => `<td${i < 3 ? ' style="text-align:left"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody>';
    csvSet('lf-did', didHead, didRows);
    $('lf-es-sub').textContent = `법정동 ${fmt(pn.dongs)}곳(시군구 ${pn.sgg}곳)을 같은 지가 값을 쓰는 묶음 ${fmt(pn.groups)}개로 합쳐, 2021→2025 민박 로그 증가분 × 연도 계수를 묶음·시군구×연도 고정효과와 함께 추정. 음영은 95% 구간(묶음 단위 군집 표준오차). 2018~2020년이 0 근처면 사전 추세가 평행합니다.`;
    const es = Y.map(y => pn.es[y]);
    lfChart($('lf-es'), $('lf-es-tip'), Y.map(String), [{ name: '민박 로그 1 증가당 지가변동률 차이', color: 'var(--c0)', vals: es.map(e => e[0]), band: es.map(e => [e[0] - 1.96 * e[1], e[0] + 1.96 * e[1]]) }], mk, v => (v > 0 ? '+' : '') + v.toFixed(2) + '%p');
    const lagHead = ['시차 k', `동 묶음 β (SE)`, '동 묶음 p', `시군구 β (SE)`, '시군구 p'];
    const lagRows = ['0', '1', '2', '3'].map(k => [`${k}년`, `${sg1(pn.lags[k][0])} (${pn.lags[k][1].toFixed(3)})`, pn.lags[k][3].toFixed(3), `${sg1(sg.lags[k][0])} (${sg.lags[k][1].toFixed(3)})`, sg.lags[k][3].toFixed(3)]);
    $('lf-lag').innerHTML = `<thead><tr>${lagHead.map((h, i) => `<th${i ? '' : ' style="text-align:left"'}>${h}</th>`).join('')}</tr></thead><tbody>` + lagRows.map(r => `<tr>${r.map((c, i) => `<td${i ? '' : ' style="text-align:left"'}>${esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody>';
    csvSet('lf-lag', lagHead, lagRows);
    $('lf-lag-note').textContent = `그해 지가변동률(%)을 k년 전 민박 로그 증가분에 회귀(2021~2025년, 동 묶음은 묶음·시군구×연도, 시군구는 시군구·시도×연도 고정효과). 0~3년 어느 시차에서도 유의한 양(+)의 반응이 없습니다. 지가가 연 단위라 분기 시차는 볼 수 없습니다.`;
    const m1 = sg.med, m2 = sg.med19;
    const medHead = ['경로', '방문 2022→25 기준', '방문 2019→25 기준'];
    const medRows = [['총효과 c: 민박 → 지가', `${sg1(m1.c[0])} (t=${m1.c[1]})`, `${sg1(m2.c[0])} (t=${m2.c[1]})`], ['a: 민박 → 방문자', `${sg1(m1.a[0])} (t=${m1.a[1]})`, `${sg1(m2.a[0])} (t=${m2.a[1]})`],
      ['b: 방문자 → 지가 (민박 통제)', `${sg1(m1.b[0])} (t=${m1.b[1]})`, `${sg1(m2.b[0])} (t=${m2.b[1]})`], ["직접효과 c'", `${sg1(m1.cp[0])} (t=${m1.cp[1]})`, `${sg1(m2.cp[0])} (t=${m2.cp[1]})`],
      ['간접효과 a×b (95% 구간)', `${sg1(m1.ab)} (${sg1(m1.ab_ci[0])} ~ ${sg1(m1.ab_ci[1])})`, `${sg1(m2.ab)} (${sg1(m2.ab_ci[0])} ~ ${sg1(m2.ab_ci[1])})`],
      ['조절: 민박 × 방문자', `${sg1(sg.mod.XM[0])} (t=${sg.mod.XM[1]})`, '-']];
    $('lf-med').innerHTML = `<thead><tr>${medHead.map((h, i) => `<th${i ? '' : ' style="text-align:left"'}>${h}</th>`).join('')}</tr></thead><tbody>` + medRows.map(r => `<tr>${r.map((c, i) => `<td${i ? '' : ' style="text-align:left"'}>${esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody>';
    csvSet('lf-med', medHead, medRows);
    $('lf-med-note').textContent = `시군구 ${m1.n}곳. 민박 = 2021→2025 로그 증가, 방문자 = 외지인+외국인 로그 증가, 지가 = 2022~2025 연 지가변동률 합(%p). 사전(2018~2021) 지가와 시도 고정효과 통제, 이분산 강건 표준오차, 간접효과는 부트스트랩 2,000회. 방문자는 지가와 함께 움직이지만(b), 민박이 방문자를 늘리지 않아(a≈0) 매개 경로가 성립하지 않습니다.`;
    const H = pn.het, hetHead = ['설정', 'β (%p/년)', 'SE', 't', 'p', '묶음 수'];
    const hetRows = [['기본: 민박 전체', ...pn.cdid, pn.groups], ['민박 2배 이상 묶음 = 처리(이분형)', ...pn.bdid, `처리 ${pn.treated}`],
      ...Object.entries(H).map(([k, v]) => [k, v[0], v[1], v[2], v[3], v[4] ?? pn.groups])];
    const hetFmt = r => [r[0], sg1(r[1]) + star(r[4]), (+r[2]).toFixed(3), (+r[3]).toFixed(2), (+r[4]).toFixed(3), typeof r[5] === 'number' ? fmt(r[5]) : r[5]];
    $('lf-het').innerHTML = `<thead><tr>${hetHead.map((h, i) => `<th${i ? '' : ' style="text-align:left"'}>${h}</th>`).join('')}</tr></thead><tbody>` + hetRows.map(hetFmt).map(r => `<tr>${r.map((c, i) => `<td${i ? '' : ' style="text-align:left"'}>${esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody>';
    csvSet('lf-het', hetHead, hetRows.map(hetFmt));
    $('lf-note').textContent = '* p<0.1, ** p<0.05, *** p<0.01. 읽는 법: 민박이 많이 는 동일수록 2022년 이후 지가변동률이 같은 시군구의 다른 동보다 낮았고, 이 차이는 주로 대도시 외국인관광 도시민박에서 나옵니다. 민박 증가 정도별 선형 추세를 통제해도 남아 사전 추세가 이어진 것만은 아닙니다. '
      + '다만 외도민이 값이 덜 오르는 저층 주거지에 들어선 결과일 수 있어 인과효과로 읽으면 안 됩니다(아래 표: 외도민은 대부분 단독·다가구·다세대에 있음. 동 전체의 주택 유형·노후도는 건축물대장이 필요해 아직 통제하지 못함). '
      + '한국부동산원 동 단위 지가변동률은 표본이 적은 동을 묶어 같은 값을 주므로 실제 비교 단위는 묶음입니다. 지가는 연 단위이고 2026년 값은 아직 없습니다.';
    if (RT) {
      const R = RT.regions, regs = Object.keys(R);
      if (!R[lfReg]) lfReg = regs[0];
      const rr = R[lfReg], rl = rr.specs[LOW], place = lfReg;
      $('lf-rent-reg').innerHTML = regs.map(k => `<button type="button" data-v="${esc(k)}" aria-pressed="${k === lfReg}">${esc(k)}</button>`).join('');
      $('lf-rent-title').textContent = `임대료는 올랐나: ${place} 단독다가구·연립다세대 전월세 (외도민 증가 계수, 2021년 = 0)`;
      const src = { 서울: '서울 열린데이터광장', 전국: '서울 열린데이터광장·국토교통부' }[lfReg] || '국토교통부';
      $('lf-rent-sub').textContent = `${src} 전월세 실거래 2018~2025년 계약 중 단독다가구·연립다세대 ${fmt(rl[4])}건(법정동 ${fmt(rl[5])}곳). ㎡당 환산 월세(월세 + 보증금 × ${RT.rate}% ÷ 12)의 로그를 2021→2025 외도민 로그 증가분 × 연도로 추정(면적·건물 나이·층 통제, 법정동 및 자치구×연도×유형×전세/월세 고정효과, 법정동 군집 표준오차). 값은 외도민 로그 1 증가(약 2.7배)당 % 차이, 음영은 95% 구간. 삼중차분은 같은 동·같은 해 아파트 대비 저층 주거의 차이라 동네 전체의 수요 변화를 지웁니다.`;
      const band = e => [e[0] - 1.96 * e[1], e[0] + 1.96 * e[1]], res = Y.map(y => rr.es[y]), rd = Y.map(y => rr.ddd_es[y]);
      const rSer = [{ name: '이중차분: 저층 주거', color: 'var(--c0)', vals: res.map(e => e[0]), band: res.map(band) }, { name: '삼중차분: 같은 동·연도 아파트 대비 저층', color: 'var(--c3)', vals: rd.map(e => e[0]), band: rd.map(band) }];
      $('lf-rent-legend').innerHTML = rSer.map(x => `<span><i style="background:${x.color}"></i>${esc(x.name)}</span>`).join('');
      lfChart($('lf-rent-es'), $('lf-rent-tip'), Y.map(String), rSer, mk, v => (v > 0 ? '+' : '') + v.toFixed(1) + '%');
      $('lf-rent-h').textContent = `외도민 증가와 ㎡당 임대료 (${place} 헤도닉 이중차분)`;
      const rHead = ['표본', 'β (%)', 'SE', 't', 'p', '계약 수'];
      const rRows = Object.entries(rr.specs).map(([k, v]) => [k, sg1(v[0]) + star(v[3]), v[1].toFixed(2), v[2].toFixed(2), v[3].toFixed(3), fmt(v[4])]);
      $('lf-rent').innerHTML = `<thead><tr>${rHead.map((h, i) => `<th${i ? '' : ' style="text-align:left"'}>${h}</th>`).join('')}</tr></thead><tbody>` + rRows.map(r => `<tr>${r.map((c, i) => `<td${i ? '' : ' style="text-align:left"'}>${esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody>';
      csvSet('lf-rent', rHead, rRows);
      const pre = [2018, 2019, 2020].filter(y => Math.abs(rr.es[y][0]) > 1.96 * rr.es[y][1]);
      const apt = rr.specs['아파트 (외도민이 거의 없는 비교 대상)'], dd = rr.ddd, dpre = [2018, 2019, 2020].filter(y => Math.abs(rr.ddd_es[y][0]) > 1.96 * rr.ddd_es[y][1]);
      const read = !(rl[3] < .05 && rl[0] > 0) ? `저층 주거 전체의 95% 구간 상한이 ${sg1(rl[0] + 1.96 * rl[1])}%라 외도민이 2.7배 늘어도 임대료 상승은 많아야 그 정도입니다. 아파트는 외도민이 거의 없어 비교 대상입니다. `
        : `저층 주거 β가 양(+)으로 유의합니다(95% 구간 ${sg1(rl[0] - 1.96 * rl[1])} ~ ${sg1(rl[0] + 1.96 * rl[1])}%). `
          + (apt[3] < .05 && apt[0] > 0 ? `그러나 외도민이 거의 없는 아파트도 ${sg1(apt[0])}% 올라(p=${apt[3].toFixed(3)}) 외도민보다 그 동네 전체의 수요 변화로 읽는 편이 맞습니다. `
            : `외도민이 거의 없는 아파트에서는 차이가 없어(${sg1(apt[0])}%, p=${apt[3].toFixed(3)}) 저층 주거에 한정된 변화입니다. 외도민이 수요가 오르던 동을 골라 들어갔는지(선택)는 아래 선택효과 표에서 봅니다. `);
      const dread = `같은 동·같은 해 아파트와 비교한 삼중차분은 ${sg1(dd[0])}%${star(dd[3])}(${tp(dd[2], dd[3])})로 `
        + (dd[3] < .05 && dd[0] > 0 ? '아파트보다도 저층이 더 올라 동네 전체 수요만으로는 설명되지 않습니다. ' : dd[3] < .05 ? '저층이 아파트보다 덜 올랐습니다. ' : '동네 아파트와 차이가 없습니다. ')
        + (dpre.length ? `다만 삼중차분은 ${dpre.join('·')}년 계수가 0과 달라 저층과 아파트의 격차가 2021년 전부터 움직이고 있었습니다(그래프 주황선). ` : '');
      $('lf-rent-note').textContent = `β = 외도민 로그 1 증가당 2022~2025년 ㎡당 임대료 차이(%). ${read}${dread}`
        + (pre.length ? `이중차분(파란선)은 ${pre.join('·')}년 계수가 0과 달라 사전 추세가 완전히 평행하지는 않습니다. ` : '이중차분(파란선)은 2018~2020년 계수가 모두 0과 다르지 않아 사전 추세가 평행합니다. ')
        + '신규·갱신 계약을 모두 담고, 2021년 6월 전월세 신고제 전에는 확정일자를 받은 계약만 잡혀 계약 구성이 바뀝니다(자치구×연도 효과로 흡수). 서울 밖(국토교통부 자료)은 오피스텔을 받지 않았습니다.';
      const tHead = ['시도', '자치구', '법정동', '외도민 2021→2025', '자치구 대비 임대료 변화', '계약 수'];
      const tRows = RT.top.map(t => [t[0], t[1], t[2], `${t[3]}→${t[4]}`, t[5] == null ? '-' : pctS(t[5]), fmt(t[6])]);
      $('lf-rent-top').innerHTML = `<thead><tr>${tHead.map((h, i) => `<th${i < 3 ? ' style="text-align:left"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>` + tRows.map(r => `<tr>${r.map((c, i) => `<td${i < 3 ? ' style="text-align:left"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody>';
      csvSet('lf-rent-top', tHead, tRows);
      const sHead = ['검정', ...regs], selK = Object.keys(R[regs[0]].sel), cell = v => v ? `${sg1(v[0])}${star(v[3])} (${v[2].toFixed(1)})` : '-';
      const sRows = [['기본: 저층 주거 이중차분', ...regs.map(k => cell(R[k].specs[LOW]))], ...selK.map(q => [q, ...regs.map(k => cell(R[k].sel[q]))]),
        ['삼중차분: 같은 동·연도 아파트 대비 저층', ...regs.map(k => cell(R[k].ddd))], ['저층 주거 계약 수', ...regs.map(k => fmt(R[k].specs[LOW][4]))]];
      $('lf-rent-sel').innerHTML = `<thead><tr>${sHead.map((h, i) => `<th${i ? '' : ' style="text-align:left"'}>${esc(h)}</th>`).join('')}</tr></thead><tbody>` + sRows.map(r => `<tr>${r.map((c, i) => `<td${i ? '' : ' style="text-align:left"'}>${esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody>';
      csvSet('lf-rent-sel', sHead, sRows);
      $('lf-rent-sel-note').textContent = '값은 외도민 로그 1 증가당 %(추세는 %/년), 괄호는 t. 가짜 처치는 2018~2021년만 써서 2020~2021년을 사후로 둔 이중차분이고, 사전 추세·수준 차이는 외도민이 는 동의 2018~2021년 임대료(자치구×연도 평균 대비)가 원래 달랐는지 봅니다. 셋 다 0이면 외도민이 원래 오르던 동을 골라 들어갔다는 흔적이 없습니다. '
        + '매칭은 사전 4년 임대료 수준·추세가 가장 비슷한, 외도민이 없는 같은 시도의 동 3곳과 사전→사후 변화를 비교합니다(동마다 같은 무게). 삼중차분은 같은 동·같은 해의 아파트를 기준으로 저층의 차이만 봐 동네 전체의 수요 변화를 지웁니다.';
      const BS = RT.by_sido, cs = v => v ? `${sg1(v[0])}${star(v[3])} (${v[2].toFixed(1)})` : '-';
      const bHead2 = ['시도', '저층 계약 수', '법정동', '외도민 증가 동', '농어촌민박 증가 동', '외도민 β (t)', '농어촌민박 β (t)'];
      const bRows2 = BS.map(r => [r[0], fmt(r[1]), fmt(r[2]), fmt(r[3]), fmt(r[4]), cs(r[5]), cs(r[6])]);
      $('lf-rent-sido').innerHTML = `<thead><tr>${bHead2.map((h, i) => `<th${i ? '' : ' style="text-align:left"'}>${h}</th>`).join('')}</tr></thead><tbody>` + bRows2.map(r => `<tr>${r.map((c, i) => `<td${i ? '' : ' style="text-align:left"'}>${esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody>';
      csvSet('lf-rent-sido', bHead2, bRows2);
      $('lf-rent-sido-note').textContent = `β = 로그 1 증가당 2022~2025년 단독다가구·연립다세대 ㎡당 임대료 차이(%), 외도민과 농어촌민박 증가를 함께 넣은 추정. 증가한 동이 10곳 미만인 업종은 추정하지 않았습니다(-). 읍·면 지역은 읍면 단위로 묶었습니다.`;
      $('lf-rent-top-note').textContent = '단독다가구·연립다세대 계약의 ㎡당 임대료를 같은 자치구·연도·유형·전세/월세 평균과 면적·건물 나이·층을 맞춰 비교한 차이가 2018~2021년 평균에서 2022~2025년 평균으로 얼마나 바뀌었는지(로그×100, 약 %). 양(+)이면 외도민이 는 뒤 구 평균보다 더 올랐다는 뜻입니다. 계약이 적은 동은 값이 크게 흔들립니다.';
    }
    const B = LF.bldg;
    if (B) {
      const bHead = ['구분', ...B.kinds.map(k => `${k} %`), '건물용도 확인/전체', '주거지역 % (용도지역 확인분)'];
      const bRows = B.rows.map(([lab, v]) => [lab, ...v.slice(0, 4).map(x => x == null ? '-' : x.toFixed(1)), `${fmt(v[4])}/${fmt(v[5])}`, v[6] == null ? '-' : v[6].toFixed(1)]);
      $('lf-bldg').innerHTML = `<thead><tr>${bHead.map((h, i) => `<th${i ? '' : ' style="text-align:left"'}>${h}</th>`).join('')}</tr></thead><tbody>` + bRows.map(r => `<tr>${r.map((c, i) => `<td${i ? '' : ' style="text-align:left"'}>${esc(c)}</td>`).join('')}</tr>`).join('') + '</tbody>';
      csvSet('lf-bldg', bHead, bRows);
      $('lf-bldg-note').textContent = '외국인관광 도시민박 인허가 기록에 적힌 건물용도(건물용도명)와 용도지역의 구성비. 건물용도·용도지역이 빈 기록은 빼고 셉니다. 해외에서 단기임대가 집값을 올리는 주된 경로는 집 한 채를 통째로 장기 임대 시장에서 빼는 것인데, 외도민은 거주자가 사는 단독·다가구·다세대 주택에 주로 있고 아파트는 드뭅니다. 아파트 외도민이 너무 적어 건물 유형별 효과를 따로 추정하지는 않았습니다.';
    }
  }
  $('lf-pair').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (b) { lfPair = +b.dataset.v; renderLand(); } });
  $('lf-rent-reg').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (b) { lfReg = b.dataset.v; renderLand(); } });

  /* ---------- 관심 지역: 이 기기(localStorage)에만 저장, 칩을 누르면 그 지역으로 ---------- */
  const FAV_KEY = 'favRegions';
  // 여기서는 형식만 확인(parseReg는 아래에서 정의되어 지금 부르면 안 됨). 이름이 바뀐 지역은 그릴 때 건너뜀
  const favLoad = () => { try { const x = JSON.parse(localStorage.getItem(FAV_KEY) || '[]'); return Array.isArray(x) ? x.filter(k => typeof k === 'string') : []; } catch { return []; } };
  const favSave = xs => { try { localStorage.setItem(FAV_KEY, JSON.stringify(xs)); } catch { /* 저장소를 못 쓰면 이번 방문 동안만 */ } };
  let favs = favLoad();
  function renderFav() {
    const r = unionOn() ? null : curReg(), k = r && r.si >= 0 ? regKey(r) : null, on = !!k && favs.includes(k);
    $('fav-toggle').disabled = !k;
    $('fav-toggle').setAttribute('aria-pressed', String(on));
    $('fav-toggle').textContent = on ? '★ 관심 지역' : '☆ 관심 지역';
    $('fav-chips').innerHTML = favs.map(f => { const q = parseReg(f); return q ? `<span class="chip fav" data-fav="${esc(f)}" title="이 지역으로 이동"><span>★ ${esc(regLabel(q))}</span><button type="button" data-unfav="${esc(f)}" aria-label="${esc(regLabel(q))} 관심 지역에서 빼기">×</button></span>` : ''; }).join('');
  }
  $('fav-toggle').onclick = () => {
    const r = curReg(); if (!r || r.si < 0) return;
    const k = regKey(r); favs = favs.includes(k) ? favs.filter(x => x !== k) : [...favs, k].slice(-12);
    favSave(favs); renderFav();
  };
  $('fav-chips').addEventListener('click', async e => {
    const x = e.target.closest('[data-unfav]');
    if (x) { favs = favs.filter(f => f !== x.dataset.unfav); favSave(favs); renderFav(); return; }
    const c = e.target.closest('[data-fav]'); if (!c) return;
    const q = parseReg(c.dataset.fav); if (!q || q.si < 0) return;
    if (U) { $('cmp-union').checked = false; await applyUnion(); }
    await setSido(q.si);
    if (q.gi >= 0) setSgg(q.gi); else if (q.grp != null) await setGroup(q.grp);
  });

  /* ---------- 탭 ---------- */
  // 탭은 관광 수용태세 영역별 8개 묶음, 묶음 안에 세부 탭(하나뿐이면 세부 줄을 숨김). tab은 세부 탭 이름이라 공유 링크(#tab=…)도 그대로 씀
  const GROUPS = [['diag', [['summary', '종합'], ['compare', '지역 비교']]], ['dem', [['demand', '방문자·수요']]], ['supply', [['now', '현황'], ['trend', '동향']]],
    ['bal', [['balance', '수요 대비 숙소'], ['event', '행사 수용력']]], ['access', [['transit', '대중교통']]],
    ['res', [['tourist', '관광지·단지'], ['park', '국립공원'], ['festival', '축제'], ['food', '미식']]],
    ['policy', [['policy', '규제·지정과 검토 신호'], ['effect', '사업 전후 비교'], ['minbak', '도시민박'], ['landfx', '민박과 지가']]], ['method', [['method', '데이터·방법']]]];
  const TABS = GROUPS.flatMap(g => g[1].map(x => x[0])), groupOf = t => GROUPS.find(g => g[1].some(x => x[0] === t));
  // 섹션이 4개 이상인 탭(방문자·수요, 현황, 동향, 수요 대비 숙소)은 첫 섹션만 펼치고 나머지는 제목·설명만 보임(secfold). 제목 줄을 누르면 펼침/접힘
  function setFold(s, on) {
    s.classList.toggle('secfold', on);
    const b = s.querySelector('.foldbtn'); b.setAttribute('aria-expanded', String(!on)); b.textContent = on ? '펼치기 ▾' : '접기 ▴';
  }
  for (const t of TABS) {
    const ss = [...document.querySelectorAll(`section[data-tab="${t}"]`)].filter(s => s.querySelector(':scope > .sechead > h2'));
    if (ss.length < 4) continue;
    ss.forEach((s, i) => {
      const h = s.querySelector(':scope > .sechead > h2'), row = document.createElement('div');
      row.className = 'foldrow'; h.before(row); row.append(h);
      row.insertAdjacentHTML('beforeend', '<button type="button" class="btn foldbtn"></button>');
      s.classList.add('secfoldable'); setFold(s, i > 0);
    });
  }
  document.addEventListener('click', e => { const r = e.target.closest('.secfoldable .foldrow'); if (r) { const s = r.closest('section'); setFold(s, !s.classList.contains('secfold')); } });
  const lastSub = {};
  let tab = TABS.includes(initHash.get('tab')) ? initHash.get('tab') : 'summary';
  // 자료가 들어오기 전에 다른 탭을 가려 둠: 주소의 지역을 복원하느라 setTab이 늦어져도 다른 탭의 무거운 그림은 미뤄짐
  document.querySelectorAll('[data-tab]').forEach(el => el.classList.toggle('tab-off', el.dataset.tab !== tab));
  function setTab(t) {
    tab = t;
    const g = groupOf(t);
    lastSub[g[0]] = t;
    document.querySelectorAll('[data-tab]').forEach(el => el.classList.toggle('tab-off', el.dataset.tab !== t));
    for (const [id, fn] of [...deferred]) if (!$(id).closest('.tab-off')) { deferred.delete(id); fn(); }
    document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.g === g[0])));
    const sel = $('tabs').querySelector(`[data-g="${g[0]}"]`), bar = $('tabs');  // 좁은 화면에서 고른 묶음이 가려져 있으면 보이게
    if (sel.offsetLeft < bar.scrollLeft || sel.offsetLeft + sel.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = sel.offsetLeft - 24;
    $('subtabs').hidden = g[1].length < 2;
    $('subtabs').innerHTML = g[1].map(([id, nm]) => `<button type="button" data-t="${id}" aria-selected="${id === t}">${nm}</button>`).join('');
    $('summary-card').hidden = t === 'summary' || t === 'method';  // 종합 탭에는 자체 '한눈에 보기'가 있음, 데이터·방법은 지역과 무관
    $('map-sec').hidden = t === 'method';
    if (t !== 'method' && mapReady) map.resize();
    drawRings(t === 'transit' && STN ? STN.st[stnSel] : t === 'festival' && FEST ? FEST.f[fSel] : t === 'tourist' && TRR ? TRR.t[trrSel] : null, true, t, t === 'tourist' && TRR ? TRR.r : undefined);
    if (mapReady) { map.setLayoutProperty('fest', 'visibility', t === 'festival' ? 'visible' : 'none'); map.setLayoutProperty('trr', 'visibility', t === 'tourist' ? 'visible' : 'none'); }
    if (t === 'park') loadPark();
    if (PARK) showPark(t === 'park');
    if (t === 'summary') renderOverview();
    if (t === 'policy') renderPolicy();
    if (t === 'event') renderEvent();
    if (t === 'effect') renderEffect();
    if (t === 'landfx') renderLand();
    writeHash();
  }
  $('tabs').addEventListener('click', e => { const b = e.target.closest('button[data-g]'); if (b) { const g = GROUPS.find(x => x[0] === b.dataset.g); setTab(lastSub[g[0]] || g[1][0][0]); scrollTo({ top: 0, behavior: 'smooth' }); } });
  $('subtabs').addEventListener('click', e => { const b = e.target.closest('button[data-t]'); if (b) setTab(b.dataset.t); });
  // 첫 화면 안내: 예시 지역 바로가기, 닫으면 이 브라우저에서는 다시 안 보임
  const showIntro = on => { $('intro').hidden = !on; $('intro-open').hidden = on; };
  try { if (localStorage.getItem('introHidden')) showIntro(false); } catch { /* 저장소를 못 쓰면 매번 보임 */ }
  $('intro-x').onclick = () => { showIntro(false); try { localStorage.setItem('introHidden', '1'); } catch { /* 무시 */ } };
  $('intro-open').onclick = () => { showIntro(true); try { localStorage.removeItem('introHidden'); } catch { /* 무시 */ } };
  $('intro').addEventListener('click', async e => {
    // 역할별 질문: 답이 있는 탭으로(search = 지역 검색창, radius = 지도 반경 분석 켜기)
    const q = e.target.closest('button[data-go]');
    if (q) {
      const go = q.dataset.go;
      if (go === 'search') { setTab('summary'); $('reg-q').focus(); return; }
      if (go === 'radius') { const rb = document.querySelector('.radbtn'); if (rb && rb.getAttribute('aria-pressed') !== 'true') rb.click(); $('map').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
      setTab(go.slice(4)); document.querySelector('.controls').scrollIntoView({ behavior: 'smooth' }); return;
    }
    const b = e.target.closest('button[data-ex]'); if (!b) return;
    const [sn, gn] = b.dataset.ex.split('/'), si = S.findIndex(x => x.name === sn), gi = si >= 0 ? S[si].sgg.indexOf(gn) : -1;
    if (gi < 0) return;
    await setSido(si); setSgg(gi); setTab('summary');
    document.querySelector('.controls').scrollIntoView({ behavior: 'smooth' });
  });

  /* ---------- 긴 목록은 10줄까지만 보이고 '더 보기'로 펼침 ---------- */
  const FOLD = 10, unfolded = new Set();
  function fold(el) {
    let more = el.nextElementSibling?.classList.contains('more') ? el.nextElementSibling : null;
    const n = [...el.children].filter(c => !c.classList.contains('note')).length;
    if (n <= FOLD) { el.classList.remove('folded'); if (more) more.hidden = true; return; }
    if (!more) { more = document.createElement('button'); more.className = 'btn more'; el.after(more);
      more.onclick = () => { unfolded.has(el.id) ? unfolded.delete(el.id) : unfolded.add(el.id); fold(el); }; }
    const open = unfolded.has(el.id);
    el.classList.toggle('folded', !open); more.hidden = false;
    more.textContent = open ? '접기' : `더 보기 (${fmt(n - FOLD)}개 더)`;
  }
  for (const id of ['share', 'rank', 'st-type', 'st-area', 'sup-ratio', 'mb-area']) { fold($(id)); new MutationObserver(() => fold($(id))).observe($(id), { childList: true }); }

  /* ---------- CSV 내려받기 ---------- */
  function csvSet(id, head, rows) { csvStore[id] = [head, rows]; }
  document.addEventListener('click', e => {
    const b = e.target.closest('button[data-csv]'); if (!b) return;
    const d = csvStore[b.dataset.csv]; if (!d) return;
    const cell = v => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const text = '\ufeff' + [d[0], ...d[1]].map(r => r.map(cell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    a.download = `${b.dataset.name}_${(state.cmp.length && b.dataset.csv === 'cmp-table') ? '비교' : regionName()}.csv`.replace(/[\\/:*?"<>|\s]+/g, '_');
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  /* ---------- 공유 링크: 탭·지역·영업 상태·비교 목록을 주소(#)에 담음 ---------- */
  let restoring = true;
  function regKey(r) { return r.si < 0 ? '전국' : S[r.si].name + (r.grp != null ? '/' + S[r.si].groups[r.grp].name : r.gi >= 0 ? '/' + S[r.si].sgg[r.gi] : ''); }
  function writeHash() {
    if (restoring) return;
    const h = new URLSearchParams();
    if (tab !== 'summary') h.set('tab', tab);
    if (state.sido >= 0) h.set('r', state.grp >= 0 ? regKey(curReg()) : [S[state.sido].name, state.sgg >= 0 && S[state.sido].sgg[state.sgg], state.dong >= 0 && dongList()[state.dong], state.ri >= 0 && riList()[state.ri]].filter(Boolean).join('/'));
    if (state.status !== 0) h.set('st', state.status);
    if (state.cmp.length) h.set('cmp', state.cmp.map(regKey).join(','));
    if (U && unionOn()) h.set('u', '1');
    history.replaceState(null, '', h.toString() ? '#' + h : location.pathname + location.search);
  }
  const parseReg = k => { // '전국', '부산광역시', '부산광역시/해운대구' → {si, gi}; 이름이 바뀌어 없으면 null
    if (k === '전국') return { si: -1, gi: -1 };
    const [a, b] = k.split('/'), si = S.findIndex(s => s.name === a), gi = si >= 0 && b ? S[si].sgg.indexOf(b) : -1;
    const grp = si >= 0 && b ? (S[si].groups || []).findIndex(g => g.name === b) : -1;
    if (grp >= 0) return { si, gi: -1, grp };
    return si < 0 || (b && gi < 0) ? null : { si, gi };
  };
  async function restore() {
    const st = initHash.get('st');
    if (st != null && ['-1', '0', '1', '2'].includes(st)) { state.status = +st; $('f-status').value = st; }
    for (const k of (initHash.get('cmp') || '').split(',').filter(Boolean)) { const r = parseReg(k); if (r) state.cmp.push(r); }
    if (state.cmp.length) renderChips();
    const [a, b, c, d] = (initHash.get('r') || '').split('/');
    const si = a ? S.findIndex(s => s.name === a) : -1;
    if (si >= 0) {
      await setSido(si);
      const gi = b ? S[si].sgg.indexOf(b) : -1, grp = b ? (S[si].groups || []).findIndex(g => g.name === b) : -1;
      if (gi >= 0) setSgg(gi); else if (grp >= 0) await setGroup(grp);
      const di = c ? dongList().indexOf(c) : -1; if (di >= 0) setDong(di);
      const ri = d ? riList().indexOf(d) : -1; if (ri >= 0) setRi(ri);
    }
    if (initHash.get('u') === '1' && state.cmp.length) { $('cmp-union').checked = true; await applyUnion(); }
    restoring = false;
    setTab(tab);
  }
  $('share-link').onclick = async () => {
    writeHash();
    try { await navigator.clipboard.writeText(location.href); $('share-link').textContent = '복사됨 ✓'; }
    catch { prompt('이 주소를 복사하세요', location.href); }
    setTimeout(() => { $('share-link').innerHTML = '🔗<span class="lbl"> 링크 복사</span>'; }, 1500);
  };

  /* ---------- tour / terrain controls, footer ---------- */
  $('tourlist').innerHTML = TOUR.types.map((n, i) => `<div class="chk"><input type="checkbox" id="tour${i}" data-i="${i}"${state.tour.has(i) ? ' checked' : ''}><label for="tour${i}"><span class="sw ring" style="border-color:${TOUR_COL[i]}"></span>${esc(n)}</label><span class="n">${fmt(TOUR.counts[i] || 0)}</span></div>`).join('');
  $('tourlist').addEventListener('change', e => { const i = +e.target.dataset.i; e.target.checked ? state.tour.add(i) : state.tour.delete(i); drawTour(); renderSupply(); });
  // 지도 보기: 교통·관광·인구감소 묶음을 켜고 끄며 여러 개를 함께 고를 수 있음. '기본'은 묶음을 모두 끔.
  // 묶음 버튼은 그 레이어가 모두 켜져 있으면 눌린 상태(체크박스를 손으로 바꿔도 다시 계산). 관광지는 켤 때만 함께 켬(지표 계산에도 쓰여 끄지 않음)
  const PRESET = { transit: ['ck-rail', 'ck-ktx', 'ck-bus', 'ck-air'], tour: ['ck-park', 'ck-food0', 'ck-food1'], decl: ['ck-decl'] };
  const ALL_LAYERS = Object.values(PRESET).flat();
  const setCk = (id, on) => { const el = $(id); if (el && el.checked !== on) { el.checked = on; el.dispatchEvent(new Event('change', { bubbles: true })); } };
  const syncPreset = () => document.querySelectorAll('#map-preset button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === 'base'
    ? ALL_LAYERS.every(id => !$(id).checked) : PRESET[b.dataset.v].every(id => $(id).checked))));
  $('map-preset').addEventListener('click', e => {
    const b = e.target.closest('button[data-v]'); if (!b) return;
    if (b.dataset.v === 'base') ALL_LAYERS.forEach(id => setCk(id, false));
    else {
      const on = b.getAttribute('aria-pressed') !== 'true';
      PRESET[b.dataset.v].forEach(id => setCk(id, on));
      if (on && b.dataset.v === 'tour') setCk('tour0', true);
    }
    syncPreset();
  });
  document.querySelector('.mapgrid .rail').addEventListener('change', e => { if (e.target.type === 'checkbox') syncPreset(); });
  $('ck-shade').onchange = e => { if (mapReady) map.setLayoutProperty('hillshade', 'visibility', e.target.checked ? 'visible' : 'none'); };
  $('ck-3d').onchange = e => {
    if (!mapReady) return;
    if (e.target.checked) { map.setTerrain({ source: 'dem3d', exaggeration: 1.5 }); map.easeTo({ pitch: 55, duration: 800 }); }
    else { map.setTerrain(null); map.easeTo({ pitch: 0, duration: 600 }); }
  };
  const c = meta.coords, d = meta.dedupe;
  $('foot').textContent = `숙박업과 관광숙박업에 함께 등록된 시설 ${fmt(d.removed)}건은 관광숙박업으로만 셌습니다. 좌표가 없는 야영장 ${fmt(c.dropped_campgrounds)}곳은 제외했고, 좌표가 없는 그 밖의 시설 ${fmt(c.no_coords)}곳은 통계에는 넣고 지도에서는 뺐습니다. 읍·면·동과 리는 주소의 법정동 기준입니다. 출처: 행정안전부 지방행정인허가 API, 한국관광공사 TourAPI·데이터랩(공공데이터포털), 지형 AWS Terrain Tiles, 행정구역 경계 통계청 SGIS(공공누리 제1유형)·vuski/admdongkor(CC BY 4.0).`;
  /* ---------- 한국관광공사 한국관광 데이터랩 2026 보고서 참고값(kto_reports_2026.json) ---------- */
  getJSON('kto_reports_2026.json', null).then(k => {
    if (!k) return;
    const k12 = k.trend_trip_12, k13 = k.trend_trip_13;
    if (k12) {
      const nf = (v, d = 1) => v == null ? '-' : (+v).toFixed(d);
      const head = ['시도', '수요 비중(%)', '객실 공급 비중(%)', '상대지수(수요÷공급)', '월별 수요 변동계수'];
      const rows = k12.rows.map(r => [r.sd, nf(r.demand), nf(r.supply), nf(r.index, 2), nf(r.cv)]);
      $('k12-table').innerHTML = `<thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>` + rows.map(r =>
        `<tr><td style="font-weight:700">${esc(r[0])}</td><td>${r[1]}</td><td>${r[2]}</td><td>${r[3]}</td><td>${r[4]}</td></tr>`).join('') + '</tbody>';
      csvSet('k12', head, rows);
      $('k12-note').innerHTML = `출처: 한국관광공사 <a href="${esc(k12.url)}" target="_blank" rel="noopener">${esc(k12.title)}</a>(2026-08-31). ${esc(k12.period)} `
        + `상대지수는 수요 비중을 객실 공급 비중으로 나눈 값이며 1을 넘으면 수요 비중이 객실 비중보다 크다는 뜻입니다. ${k12.summary.map(esc).join(' ')} `
        + '세종은 수요 비중이 1% 미만으로 분모가 작아 상대지수가 크게 나타나 해석에 주의해야 합니다. 통신 기반 숙박 수요에는 가족과 친지 방문 같은 비상업적 체류가 포함될 수 있고 월 단위 집계라 주중과 주말 차이, 명절과 연휴의 단기 집중은 충분히 반영하지 못합니다.';
      $('k12-sec').hidden = false;
    }
    if (k13) {
      const head = ['유형', '방문자 비중(%)', '최근 3년 방문자 증가율(%)', '방문당 결제액(만 원)', '평균 체류(일)', '재방문 비중(%)', '비수도권 소비 비중(%)'];
      const rows = k13.types.map(t => [t.name, t.share, t.growth, t.spend, t.stay, t.repeat, t.noncap]);
      $('k13-table').innerHTML = `<thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>` + rows.map(r =>
        `<tr><td style="font-weight:700">${esc(r[0])}</td>` + r.slice(1).map(v => `<td>${fmt(v)}</td>`).join('') + '</tr>').join('') + '</tbody>';
      csvSet('k13', head, rows);
      const lh = ['방문회차', '전체 럭셔리관광객 방문당 숙박 소비(만 원)', '일본 럭셔리관광객 방문당 숙박 소비(만 원)'];
      const lr = k13.luxury_lodging.map(x => [x.visit, x.all, x.japan]);
      $('k13-lux').innerHTML = `<thead><tr>${lh.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>` + lr.map(r =>
        `<tr><td style="font-weight:700">${esc(r[0])}</td><td>${fmt(r[1])}</td><td>${fmt(r[2])}</td></tr>`).join('') + '</tbody>';
      csvSet('k13-lux', lh, lr);
      $('k13-note').innerHTML = `출처: 한국관광공사 <a href="${esc(k13.url)}" target="_blank" rel="noopener">${esc(k13.title)}</a>(2026-11-30). ${esc(k13.period)} `
        + k13.notes.map(esc).join(' ') + ' 유형 정의: ' + k13.types.map(t => `${esc(t.name)}(${esc(t.basis)})`).join(', ') + '.';
      $('k13-sec').hidden = false;
    }
    if (k.reports && k.reports.length) {
      const head = ['발간일', '보고서(제목을 누르면 원문)', '링크', '핵심 내용'];
      const rows = k.reports.map(r => [r.date, r.title, r.url, r.point]);
      $('kto-ref').innerHTML = `<thead><tr>${['발간일', '보고서(제목을 누르면 원문)', '핵심 내용'].map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>` + k.reports.map(r =>
        `<tr><td style="white-space:nowrap">${esc(r.date)}</td><td><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title)}</a></td><td>${esc(r.point)}</td></tr>`).join('') + '</tbody>';
      csvSet('kto-ref', head, rows);
      $('kto-ref-note').textContent = `한국관광 데이터랩 게시물 기준이며, 이 목록은 2026년에 보낸 데이터랩 뉴스레터 ${k.updated} 기준으로 정리했습니다. ${k.about}`;
    }
  });
  renderArrivals();
  update(false);
  await restore();
})();
