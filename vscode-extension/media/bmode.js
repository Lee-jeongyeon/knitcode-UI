/* KnitCode B mode: project-grounded architecture map with no external services. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const CALL_TYPES = new Set(['calls', 'instantiates', 'calls_override', 'calls_implicit']);
  const ROOT_CHUNK = 8;
  // Architecture layer heuristic adapted from Understand Anything (MIT):
  // packages/core/src/analyzer/layer-detector.ts. These are name-based suggestions,
  // not code-behavior assertions. See THIRD_PARTY_NOTICES.md.
  const ARCH_LAYERS = [
    {id:'entry', name:'Entry · 실행 진입', description:'__main__ 실행 블록 등 코드에서 확인한 시작점 후보', words:['__main__','wsgi','asgi','manage']},
    {id:'api', name:'Server API · 요청 수신', description:'서버 라우트·컨트롤러 등 요청을 받는 코드 후보', words:['routes','route','controller','handler','endpoint']},
    {id:'public_api', name:'Public API · 공개 인터페이스', description:'라이브러리가 외부에 제공하는 코드 인터페이스 (HTTP 서버와 구분)', words:['api','interface']},
    {id:'service', name:'Service · 기능 처리', description:'서비스·유스케이스 등 핵심 동작 관련 후보 (코드·경로 근거 확인)', words:['service','usecase','business']},
    {id:'processing', name:'Implementation · 내부 처리', description:'호출 관계상 인터페이스와 다른 계층 사이에 있는 내부 함수 집합 후보', words:[]},
    {id:'data', name:'Persistence · DB 접근', description:'데이터베이스·ORM·영속 저장 코드 후보', words:['database','db','migration','repository','repo','storage']},
    {id:'domain', name:'Domain · 데이터 모델', description:'자료형·스키마·DTO 등 (DB 저장 기능과 구분)', words:['model','models','entity','schema','dto']},
    {id:'ui', name:'UI · 화면', description:'화면·뷰·컴포넌트 관련 이름', words:['component','view','page','screen','layout','widget','ui','frontend']},
    {id:'middleware', name:'Middleware · 요청 보조', description:'미들웨어·인터셉터·가드 관련 이름', words:['middleware','interceptor','guard','filter','pipe']},
    {id:'external', name:'External · 외부 통신', description:'HTTP 클라이언트·외부 SDK·전송 어댑터 관련 코드 후보', words:['client','integration','external','sdk','vendor','adapter','transport']},
    {id:'background', name:'Background · 비동기 작업', description:'작업자·스케줄러·큐·프로세서 관련 이름', words:['worker','job','queue','cron','consumer','processor','scheduler','background']},
    {id:'utils', name:'Utilities · 공통 기능', description:'공통 유틸리티·헬퍼·공유 코드 관련 이름', words:['util','helper','lib','common','shared']},
    {id:'tests', name:'Test · 검증', description:'테스트 파일·테스트 관련 디렉터리', words:['test','spec','__test__','__tests__','testing','fixtures']},
    {id:'config', name:'Config · 설정', description:'환경 설정·구성 파일 관련 이름', words:['config','setting','env']},
  ];
  const CORE_LAYER = {id:'core', name:'미분류 · 역할 확인 필요', description:'확실한 역할 단서가 부족한 코드. Core 기능으로 단정하지 않습니다.', words:[]};
  let viewStyle = 'roles';
  // Exact path segment matching first, filename tokens second. No substring guesses.
  function detectArchitectureLayer(filePath, evidence) {
    // Code evidence is produced by architecture_evidence.py using Python AST only.
    // It remains a role hypothesis; it does NOT establish verified business semantics.
    if (evidence && typeof evidence.role === 'string') {
      const found = ARCH_LAYERS.find(x=>x.id===evidence.role) || (evidence.role==='core' ? CORE_LAYER : undefined);
      if (found) return {layer:found,evidence:(evidence.evidence||[])[0] || '근거 없음',
        basis:evidence.basis || 'none',confidence:evidence.confidence || 'low'};
    }
    const parts = String(filePath).replace(/\\/g,'/').toLowerCase().split('/');
    const fileName = parts.pop() || '';
    if (isTestPath(filePath)) return {layer:ARCH_LAYERS.find(x=>x.id==='tests'), evidence:'테스트 경로 또는 파일명'};
    for (const layer of ARCH_LAYERS) {
      for (const dir of parts) {
        if (layer.words.some(w=>dir===w || dir===w+'s')) return {layer,evidence:dir+'/'};
      }
    }
    const tokens = fileName.replace(/\.py$/,'').split(/[_\-.]+/).filter(Boolean);
    for (const layer of ARCH_LAYERS) {
      const word = tokens.find(t=>layer.words.some(w=>t===w||t===w+'s'));
      if (word) return {layer,evidence:word+' (파일명)'};
    }
    return {layer:CORE_LAYER,evidence:'일치하는 경로 규칙 없음'};
  }
  const SVG_NS = 'http://www.w3.org/2000/svg';
  let source, model;
  let showTests = false, selectedGroup, selectedFile, selectedFunction;
  let activeQuestion = '', highlight = new Set(), questionFocus;
  // Per-function relevance for the active question: id → {score, detail}. Lets a highlighted area list all its related functions.
  let questionScores = new Map();
  // Feature-structure questions: each answer is a set of highlighted areas on the map.
  const QUESTIONS = {start:'어느 영역부터 보면 되나요?', concepts:'핵심 데이터·개념은 어느 영역에 있나요?', boundary:'바깥과는 어디서 연결되나요?',
    hub:'다른 영역과 가장 많이 이어진 중심 영역은?', careful:'고칠 때 조심해야 할 영역은?', recent:'최근에 많이 바뀐 영역은?'};
  let resizeQueued = false;
  // Map zoom: the canvas is laid out at (viewport width / k) and scaled by k, so zooming out shows more columns at once.
  let zoomK = 1;
  const ZOOM_MIN = .3, ZOOM_MAX = 2;
  function mapViewport() {
    const scroll = $('b-map-scroll'), style = getComputedStyle(scroll);
    const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight), padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const maxH = parseFloat(style.maxHeight);
    return {scroll, w: scroll.clientWidth - padX, h: (Number.isFinite(maxH) ? maxH : scroll.clientHeight) - padY};
  }
  function layoutZoom() {
    const canvas = $('b-canvas'), box = $('b-zoom-box'), {w} = mapViewport();
    canvas.style.width = `${Math.max(0, w / zoomK)}px`;
    canvas.style.transform = zoomK === 1 ? '' : `scale(${zoomK})`;
    box.style.width = `${Math.max(canvas.offsetWidth, $('b-group-grid').scrollWidth) * zoomK}px`;
    box.style.height = `${Math.max(canvas.offsetHeight, $('b-group-grid').scrollHeight) * zoomK}px`;
    $('b-zoom-value').textContent = `${Math.round(zoomK * 100)}%`;
  }
  function setZoom(k, anchorX, anchorY) {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, k));
    if (Math.abs(next - zoomK) < .001) return;
    const {scroll} = mapViewport();
    // Keep the map point under the cursor (or the view centre) in place.
    const ax = anchorX ?? scroll.clientWidth / 2, ay = anchorY ?? scroll.clientHeight / 2;
    const px = (scroll.scrollLeft + ax) / zoomK, py = (scroll.scrollTop + ay) / zoomK;
    zoomK = next; layoutZoom(); drawLinks();
    scroll.scrollLeft = px * zoomK - ax; scroll.scrollTop = py * zoomK - ay;
  }
  function fitZoom() {
    // The layout reflows with the width, so search downward for the largest scale whose height fits.
    const {h} = mapViewport(), canvas = $('b-canvas');
    let k = 1;
    for (; k > ZOOM_MIN; k = Math.round((k - .05) * 100) / 100) {
      zoomK = k; layoutZoom();
      if (canvas.offsetHeight * k <= h) break;
    }
    zoomK = Math.max(ZOOM_MIN, k); layoutZoom(); drawLinks();
    const {scroll} = mapViewport(); scroll.scrollLeft = 0; scroll.scrollTop = 0;
  }

  function element(tag, text, parent, className, onClick) {
    const n = document.createElement(tag);
    if (text !== undefined && text !== null) n.textContent = String(text);
    if (className) n.className = className;
    if (parent) parent.appendChild(n);
    if (onClick) n.addEventListener('click', onClick);
    return n;
  }
  function isTestPath(p) { return /(^|\/)(test|tests|testing|fixtures)(\/|$)|(^|\/)test_[^/]+\.py$|_test\.py$/.test(p); }
  function displayName(file) { return file.split('/').pop(); }
  function truncate(s, max = 42) { return s.length > max ? s.slice(0, max - 1) + '…' : s; }
  function groupLabel(key, chunk) {
    if (key === '@root') return chunk == null ? '프로젝트 최상위' : `최상위 파일 · ${chunk + 1}`;
    return key + '/';
  }

  // Symbol-level architectural groups supplied by architecture_hierarchy.py.
  // Keep the original file/folder display for compatibility. A single file may
  // belong to many functional areas, but each symbol has one navigable group.
  function computeSemantic(data) {
    const h = data.architecture_hierarchy;
    const files = new Map(), nodeById = new Map(), nodeGroup = new Map();
    const incomingNodes = new Map(), outgoingNodes = new Map();
    for (const n of data.nodes || []) {
      nodeById.set(n.id,n);
      if (n.type === 'file' && n.file) files.set(n.file, {
        id:n.id,path:n.file,name:displayName(n.file),test:isTestPath(n.file),
        changes:data.history?.changes?.[n.file] || 0,functions:[],groups:new Set(),
        group:undefined,roleAnalysis:data.architecture_roles?.[n.file] || null
      });
    }
    for (const n of data.nodes || []) if (['function','method'].includes(n.type) && files.has(n.file)) {
      files.get(n.file).functions.push(n);
    }
    const groups = new Map();
    for (const gg of h.groups) {
      if (!gg.function_ids?.length) continue;
      const memberFiles = [...new Set(gg.files || [])].map(f=>files.get(f)).filter(Boolean);
      const g = {
        id:gg.id,name:gg.name,description:gg.description,
        layer:gg.layer,layerName:gg.layer_name,roleId:gg.role,
        evidence:new Set(gg.examples?.flatMap(e=>e.evidence?.map(v=>v.detail)||[]) || []),
        files:memberFiles, functionIds:gg.function_ids.filter(id=>nodeById.has(id)),
        test:!!gg.test,codeFiles:gg.code_evidence_count || 0,
        pathFiles:gg.name_hint_count || 0,graphFiles:0,undecidedFiles:0,
        functions:gg.symbol_count || gg.function_ids.length,
        changes:memberFiles.reduce((sum,f)=>sum+(f.changes||0),0),
        incoming:0,outgoing:0,incomingGroups:new Set(),outgoingGroups:new Set()
      };
      groups.set(g.id,g);
      for (const id of g.functionIds) nodeGroup.set(id,g.id);
      for (const f of memberFiles) {
        f.groups.add(g.id);
        if (!f.group) f.group=g.id;
      }
    }
    // An explicit uncertainty bucket is not a 'core service' claim.
    const unmatched = (h.metrics?.unclassified_ids || []).filter(id=>nodeById.has(id));
    if (unmatched.length) {
      const uf=[...new Set(unmatched.map(id=>nodeById.get(id)?.file))].map(f=>files.get(f)).filter(Boolean);
      groups.set('cap:unclassified',{
        id:'cap:unclassified',name:'분류 보류 · 확인 필요',roleId:'unclassified',layer:'unknown',
        layerName:'확인 필요',description:'이름과 코드 구조만으로는 역할을 정하기 어려운 함수·클래스예요. 핵심 기능이라는 뜻은 아니에요.',
        evidence:new Set(),files:uf,functionIds:unmatched,test:uf.length>0&&uf.every(f=>f.test),
        codeFiles:0,pathFiles:0,graphFiles:0,undecidedFiles:unmatched.length,functions:h.metrics?.unclassified_symbols||unmatched.length,
        changes:0,incoming:0,outgoing:0,outgoingGroups:new Set(),incomingGroups:new Set()
      });
      for (const id of unmatched) nodeGroup.set(id,'cap:unclassified');
    }
    const edgeMap = new Map();
    const seenCallSites = new Set();
    for (const link of h.edges || []) {
      const a=link.source_group,b=link.target_group;
      if (!groups.has(a)||!groups.has(b)||a===b) continue;
      const evs=[];
      for (const ev of link.evidence || []) {
        evs.push({source:ev.source,target:ev.target,
          sourceName:nodeById.get(ev.source)?.name || ev.source,
          targetName:nodeById.get(ev.target)?.name || ev.target,
          sourceFile:nodeById.get(ev.source)?.file || ev.file,
          targetFile:nodeById.get(ev.target)?.file || '',type:ev.type,line:ev.line});
      }
      const e={a,b,count:link.count,implicit:link.implicit||0,evidence:evs};
      edgeMap.set(a+'\0'+b,e);
      groups.get(a).outgoing += e.count;groups.get(b).incoming += e.count;
      groups.get(a).outgoingGroups.add(b);groups.get(b).incomingGroups.add(a);
    }
    for (const e of data.edges || []) if (CALL_TYPES.has(e.type)) {
      outgoingNodes.set(e.source,(outgoingNodes.get(e.source)||0)+1);
      incomingNodes.set(e.target,(incomingNodes.get(e.target)||0)+1);
    }
    const entryIds=new Set();
    for (const item of data.entry_points || []) {
      const id=typeof item==='string'?item:item?.id || item?.node_id || item?.function_id;
      if (nodeById.has(id))entryIds.add(id);
    }
    for (const id of entryIds) {
      const g=groups.get(nodeGroup.get(id));if(g)g.entry=(g.entry||0)+1;
    }
    const layerRank={interface:0,core:1,integration:2,state:3,output:4,support:5,unknown:6};
    const sorted=[...groups.values()].sort((a,b)=>(layerRank[a.layer]??8)-(layerRank[b.layer]??8)||b.functions-a.functions||a.name.localeCompare(b.name));
    // The model is an architectural hypothesis, not a topological execution plan.
    return {files,groups,sorted,edges:[...edgeMap.values()],nodeById,nodeGroup,
      entryIds,incomingNodes,outgoingNodes,semantic:true,profile:h.profile,
      metrics:h.metrics || {}};
  }

  function compute(data) {
    if (viewStyle === 'roles' && data.architecture_hierarchy?.groups?.length) return computeSemantic(data);
    const files = new Map();
    const nodeFile = new Map();
    const nodeById = new Map();
    for (const n of data.nodes || []) {
      nodeById.set(n.id, n);
      if (n.file) nodeFile.set(n.id, n.file);
      if (n.type === 'file' && n.file) files.set(n.file, {
        id: n.id, path: n.file, name: displayName(n.file),
        test: isTestPath(n.file), changes: data.history?.changes?.[n.file] || 0,
        functions: [], group: undefined, roleAnalysis: data.architecture_roles?.[n.file] || null
      });
    }
    for (const n of data.nodes || []) if (['function', 'method'].includes(n.type) && files.has(n.file)) {
      files.get(n.file).functions.push(n);
    }
    const roots = [...files.values()].filter(f => !f.path.includes('/')).sort((a,b) => a.path.localeCompare(b.path));
    const rootChunkByFile = new Map();
    roots.forEach((f, i) => rootChunkByFile.set(f.path, roots.length <= ROOT_CHUNK ? null : Math.floor(i / ROOT_CHUNK)));
    const groups = new Map();
    const coreOrdered = viewStyle === 'roles' ? [...files.values()]
      .filter(f=>detectArchitectureLayer(f.path, f.roleAnalysis).layer.id==='core')
      .sort((a,b)=>a.path.localeCompare(b.path)) : [];
    const coreChunk = new Map(coreOrdered.map((f,i)=>[f.path,coreOrdered.length<=ROOT_CHUNK?null:Math.floor(i/ROOT_CHUNK)]));
    for (const f of files.values()) {
      const role = detectArchitectureLayer(f.path, f.roleAnalysis);
      const first = viewStyle === 'roles' ? 'role:'+role.layer.id : (f.path.includes('/') ? f.path.split('/')[0] : '@root');
      const coreFiles = viewStyle === 'roles' && role.layer.id === 'core';
      // Keep large unclassified groups readable; unlike semantics, these splits
      // are purely presentational and must never imply architectural layers.
      const coreIndex = coreFiles ? coreChunk.get(f.path) : null;
      const chunk = coreFiles ? coreIndex : (viewStyle === 'folders' && first === '@root' ? rootChunkByFile.get(f.path) : null);
      const id = chunk == null ? first : `${first}:${chunk}`;
      let g = groups.get(id);
      if (!g) {
        g = {id, name: viewStyle === 'roles' ? (role.layer.name + (chunk != null ? ` · ${chunk+1}` : '')) : groupLabel(first, chunk),
          description: viewStyle === 'roles' ? role.layer.description : '같은 폴더의 파일을 묶은 영역',
          roleId: viewStyle === 'roles' ? role.layer.id : 'folder', evidence: new Set(), files: [], test: true,
          codeFiles: 0, pathFiles: 0, graphFiles: 0, undecidedFiles: 0,
          functions: 0, changes: 0, incoming: 0, outgoing: 0, outgoingGroups: new Set(), incomingGroups: new Set()};
        groups.set(id, g);
      }
      f.group = id;
      g.evidence.add(viewStyle === 'roles' ? role.evidence : f.path.split('/')[0] || f.path);
      g.files.push(f);
      if (role.basis === 'code') g.codeFiles++;
      else if (role.basis === 'callgraph') g.graphFiles++;
      else if (role.basis === 'path') g.pathFiles++;
      else g.undecidedFiles++;
      g.functions += f.functions.length;
      g.changes += Number(f.changes) || 0;
      if (!f.test) g.test = false;
    }
    for (const g of groups.values()) g.files.sort((a,b) => a.path.localeCompare(b.path));

    const edges = new Map();
    const seenPairs = new Set();
    const incomingNodes = new Map(), outgoingNodes = new Map();
    for (const e of data.edges || []) {
      if (!CALL_TYPES.has(e.type)) continue;
      const fromFile = files.get(nodeFile.get(e.source));
      const toFile = files.get(nodeFile.get(e.target));
      if (!fromFile || !toFile) continue;
      const nodeKey = e.source + '\u0000' + e.target + '\u0000' + e.type;
      if (seenPairs.has(nodeKey)) continue;
      seenPairs.add(nodeKey);
      outgoingNodes.set(e.source, (outgoingNodes.get(e.source) || 0) + 1);
      incomingNodes.set(e.target, (incomingNodes.get(e.target) || 0) + 1);
      if (fromFile.group === toFile.group) continue;
      const key = fromFile.group + '\u0000' + toFile.group;
      if (!edges.has(key)) edges.set(key, {a: fromFile.group, b: toFile.group, count: 0, implicit: 0, evidence: []});
      const link = edges.get(key);
      link.count++;
      if (link.evidence.length < 12) {
        const src = nodeById.get(e.source), dst = nodeById.get(e.target);
        link.evidence.push({source:e.source, target:e.target, sourceName:src?.name || e.source,
          targetName:dst?.name || e.target, sourceFile:fromFile.path, targetFile:toFile.path, type:e.type});
      }
      if (e.type === 'calls_implicit') link.implicit++;
      const a = groups.get(fromFile.group), b = groups.get(toFile.group);
      a.outgoing++; b.incoming++;
      a.outgoingGroups.add(b.id); b.incomingGroups.add(a.id);
    }
    const entryIds = new Set();
    for (const item of data.entry_points || []) {
      const id = typeof item === 'string' ? item : item?.id || item?.node_id || item?.function_id;
      if (nodeById.has(id)) entryIds.add(id);
    }
    for (const f of files.values()) {
      for (const n of f.functions) if (entryIds.has(n.id)) {
        groups.get(f.group).entry = (groups.get(f.group).entry || 0) + 1;
      }
    }
    // Stable ordering. Entry candidates first, then groups with more outgoing than incoming edges.
    const sorted = [...groups.values()].sort((a,b) => {
      const score = g => (g.entry || 0) * 50 + (g.outgoing > 0 && g.incoming === 0 ? 20 : 0) + Math.min(g.outgoing, 10);
      if (viewStyle === 'roles') {
        const rank = id => ARCH_LAYERS.findIndex(x=>x.id === id);
        const ra = rank(a.roleId), rb = rank(b.roleId);
        if (ra !== rb) return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb);
      }
      return score(b) - score(a) || a.name.localeCompare(b.name);
    });
    return {files, groups, sorted, edges: [...edges.values()], nodeById, entryIds, incomingNodes, outgoingNodes};
  }
  function availableGroups() { return model?.sorted.filter(g => showTests || !g.test) || []; }
  function visibleEdges() {
    const shown = new Set(availableGroups().map(g => g.id));
    return model.edges.filter(e => shown.has(e.a) && shown.has(e.b)).sort((a,b) => b.count - a.count);
  }
  function summary() {
    if (!model) return;
    const groups = availableGroups();
    const project = source.project || {};
    $('b-overview').textContent = model.semantic ? `${model.profile?.label || 'Python 프로젝트'} · 역할을 추정한 함수·클래스 ${model.metrics?.classified_symbols || 0}개 · 분류 보류 ${model.metrics?.unclassified_symbols || 0}개` : project.description
      ? `${project.name || '프로젝트'} — ${truncate(String(project.description), 190)}`
      : `${project.name || 'Python 프로젝트'}의 파일·함수 호출 관계를 ${viewStyle === 'roles' ? '코드 사용 신호와 경로 규칙에 따른 역할 후보' : '실제 폴더'}로 묶어 표시합니다. 기능적 의미나 실행 순서는 확정되지 않습니다.`;
    $('b-stat-files').textContent = String([...model.files.values()].filter(f => showTests || !f.test).length);
    $('b-stat-groups').textContent = String(groups.length);
    $('b-stat-links').textContent = String(visibleEdges().length);
    $('b-legend').textContent = model.semantic ? '영역은 함수·클래스의 역할을 자동으로 추정한 묶음이에요 · 화살표는 코드에서 찾은 호출 관계이고, 실행 순서나 데이터 흐름은 아니에요' : `${viewStyle === 'roles' ? '역할 이름은 코드 구조와 파일 경로로 추정했어요 · 근거는 파일을 누르면 볼 수 있어요 · ' : '실제 디렉터리 기준 · '}호출 관계 ${visibleEdges().length}개 방향 · 선은 최대 18개 · 실행 순서나 데이터 흐름은 아니에요`;
  }
  function selectGroup(id) {
    if (!model?.groups.has(id)) return;
    selectedGroup = id; selectedFile = undefined; selectedFunction = undefined;
    // An area that is part of the current answer keeps the question: the detail panel lists its related functions.
    if (activeQuestion && highlight.has(id)) {
      renderGraph(); detail(); markAnswerArea();
      $('b-detail-content')?.closest('section, .b-detail')?.scrollIntoView?.({behavior: 'smooth', block: 'nearest'});
      return;
    }
    activeQuestion = ''; questionScores = new Map(); highlight = new Set([id]);
    for(const link of model.edges)if(link.a===id)highlight.add(link.b);else if(link.b===id)highlight.add(link.a);
    render();
  }
  function markAnswerArea() {
    for (const row of document.querySelectorAll('#b-question-answer [data-group]')) row.classList.toggle('active', row.dataset.group === selectedGroup);
  }
  function selectFile(path) {
    const f = model?.files.get(path); if (!f) return;
    selectedGroup = f.groups?.has(selectedGroup) ? selectedGroup : f.group; selectedFile = path; selectedFunction = undefined;
    activeQuestion = ''; highlight = new Set([f.group]);
    render();
  }
  function selectFunction(id) {
    const n = model?.nodeById.get(id); if (!n || !model.files.has(n.file)) return;
    selectedGroup = model.nodeGroup?.get(id) || model.files.get(n.file).group; selectedFile = n.file; selectedFunction = id;
    activeQuestion = ''; questionScores = new Map(); highlight = new Set([selectedGroup]);
    render();
  }
  function renderGraph() {
    const box = $('b-group-grid'); box.replaceChildren();
    const groups = availableGroups();
    if (!groups.length) { element('p', '분석 결과에서 표시할 Python 파일을 찾지 못했습니다.', box, 'b-placeholder'); return; }
    // Place components by graph depth, so the arrows mostly follow a left-to-right story.
    // The heuristic falls back to a single column for cyclic/isolated groups; no execution order is claimed.
    const ids = new Set(groups.map(g => g.id));
    const uniqueEdges = visibleEdges();
    const inDegree = new Map(groups.map(g => [g.id, 0]));
    const forward = new Map(groups.map(g => [g.id, []]));
    const level = new Map(groups.map(g => [g.id, 0]));
    for (const edge of uniqueEdges) {
      if (!ids.has(edge.a) || !ids.has(edge.b)) continue;
      if (forward.get(edge.a).includes(edge.b)) continue;
      forward.get(edge.a).push(edge.b);
      inDegree.set(edge.b, inDegree.get(edge.b) + 1);
    }
    const queue = groups.filter(g => inDegree.get(g.id) === 0).map(g => g.id);
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      for (const next of forward.get(id)) {
        level.set(next, Math.max(level.get(next), Math.min(4, level.get(id) + 1)));
        inDegree.set(next, inDegree.get(next) - 1);
        if (inDegree.get(next) === 0) queue.push(next);
      }
    }
    // In the logical-layer view, stable categorical lanes provide an immediate
    // architecture overview even when the call graph has cycles. Lane order is
    // for readability; actual call direction is always carried by the arrows.
    if (viewStyle === 'roles') {
      const lanes = model.semantic ? {interface:0,core:1,integration:2,state:3,output:3,support:2,unknown:3} : {entry:0,api:0,public_api:0,middleware:0,ui:0,
        service:1,processing:1,background:1,external:1,domain:1,
        data:2,utils:2,config:2,core:3,tests:3};
      for (const g of groups) level.set(g.id,lanes[model.semantic?g.layer:g.roleId]??3);
    } else if (queue.length < groups.length) {
      // Unresolved SCCs have no topological depth; spread them visually.
      const unresolved=groups.filter(g=>!queue.includes(g.id));
      unresolved.forEach((g,i)=>level.set(g.id,i%3));
    }
    // A description shared by several cards is generic text, not information about the card; keep it for the detail panel.
    const descriptionCount = new Map();
    for (const g of groups) descriptionCount.set(g.description, (descriptionCount.get(g.description) || 0) + 1);
    const maxLevel = Math.max(...[...level.values()], 0);
    // Use one clear column per dependency depth. Large graphs can scroll horizontally.
    const cols = [];
    for (let i = 0; i <= maxLevel; i++) {
      const col=element('div', undefined, box, 'b-column');
      if(model.semantic){const titles=['진입·인터페이스','핵심 기능','연동·지원','데이터·표현·기타'];element('div',titles[i] || '관련 기능',col,'b-lane-title');}
      cols.push(col);
    }
    for (const g of groups) {
      const parent = cols[level.get(g.id) || 0];
      const active = selectedGroup === g.id;
      const dim = highlight.size && !highlight.has(g.id), hit = highlight.size && highlight.has(g.id);
      const card = element('article', undefined, parent, 'b-group' + (active ? ' is-selected' : '') + (dim ? ' is-dim' : '') + (hit ? ' is-hit' : ''));
      card.dataset.groupId = g.id;
      const head = element('button', undefined, card, 'b-group-title', () => selectGroup(g.id));
      element('span', g.name, head, 'b-group-name');
      card.dataset.role = g.roleId;
      if (model.semantic) card.dataset.layer = g.layer;
      card.title = g.description;
      if (g.description && descriptionCount.get(g.description) === 1) element('p', g.description, card, 'b-group-description');
      element('span', '↗', head, 'b-group-enter');
      element('p', model.semantic ? `함수·클래스 ${g.functions}개 · 파일 ${g.files.length}개` : `파일 ${g.files.length}개 · 함수 ${g.functions}개`, card, 'b-group-meta');
      const chips = element('div', undefined, card, 'b-files');
      if (model.semantic) {
        for(const id of (g.functionIds || []).slice(0,4)) {
          const fn=model.nodeById.get(id);if(!fn)continue;
          const chip=element('button',truncate(fn.name.split('.').slice(-2).join('.'),27),chips,'b-file-chip',()=>selectFunction(id));
          chip.title=`${fn.file}:${fn.lineno||1}`;
        }
        if(g.functions>4)element('button',`+ ${g.functions-4}개 더`,chips,'b-file-chip b-more-chip',()=>selectGroup(g.id));
      } else {
        for (const f of g.files.slice(0, 5)) {
          const b = element('button', truncate(f.name, 24), chips, 'b-file-chip' + (f.path === selectedFile ? ' active' : ''), () => selectFile(f.path));
          b.title = f.path;
        }
        if (g.files.length > 5) element('button', `+ ${g.files.length - 5}개 더`, chips, 'b-file-chip b-more-chip', () => selectGroup(g.id));
      }
      const bottom = element('div', undefined, card, 'b-group-bottom');
      element('span', `다른 영역 호출 ${g.outgoing}개`, bottom);
      if (g.changes) element('span', `변경 ${g.changes}회`, bottom);
    }
    scheduleLinks();
  }
  function svg(tag, attrs, parent, txt) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k,v] of Object.entries(attrs || {})) node.setAttribute(k,String(v));
    if (txt != null) node.textContent=String(txt);
    if (parent) parent.appendChild(node);
    return node;
  }
  function scheduleLinks() {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => { resizeQueued = false; drawLinks(); });
  }
  function drawLinks() {
    const canvas = $('b-canvas'), layer = $('b-links');
    if (canvas.hidden || !model || $('b-mode').hidden) return;
    layer.replaceChildren();
    layoutZoom();
    const W = Math.max(canvas.scrollWidth, canvas.clientWidth), H = Math.max(canvas.scrollHeight, canvas.clientHeight);
    layer.setAttribute('viewBox', `0 0 ${W} ${H}`);
    layer.setAttribute('width', W); layer.setAttribute('height', H);
    const defs = svg('defs', {}, layer);
    const marker = svg('marker', {id:'b-arrow', viewBox:'0 0 10 10', refX:'9', refY:'5', markerWidth:'5', markerHeight:'5', orient:'auto-start-reverse'}, defs);
    svg('path', {d:'M 0 0 L 10 5 L 0 10 z', fill:'var(--b-edge)'}, marker);
    const origin = canvas.getBoundingClientRect();
    const rects = new Map();
    for (const node of $('b-group-grid').querySelectorAll('.b-group')) {
      const r = node.getBoundingClientRect();
      // Screen rectangles include the zoom scale; the SVG lives inside the scaled canvas, so convert back.
      const k = zoomK;
      rects.set(node.dataset.groupId, {left:(r.left-origin.left)/k, right:(r.right-origin.left)/k, top:(r.top-origin.top)/k, bottom:(r.bottom-origin.top)/k,
        cx:((r.left+r.right)/2-origin.left)/k, cy:((r.top+r.bottom)/2-origin.top)/k});
    }
    const edges = visibleEdges().slice(0, model.semantic ? 14 : 18);
    const edgeDirections = new Set(edges.map(e=>e.a+'\u0000'+e.b));
    for (const e of edges) {
      const a = rects.get(e.a), b = rects.get(e.b); if (!a || !b) continue;
      const dx = b.cx-a.cx, dy=b.cy-a.cy;
      const horizontal = Math.abs(dx) > Math.abs(dy) * .9;
      let x1,y1,x2,y2, curve;
      if (horizontal) {
        const right = dx > 0;
        x1=right?a.right:a.left; x2=right?b.left:b.right; y1=a.cy; y2=b.cy;
        // Opposite-direction calls must not cover one another.
        if (edgeDirections.has(e.b+'\u0000'+e.a)) {
          const offset = e.a < e.b ? -9 : 9;
          y1+=offset;y2+=offset;
        }
        const spread = Math.max(24,Math.min(65,Math.abs(x2-x1)*.4));
        curve=`M ${x1} ${y1} C ${x1+(right?spread:-spread)} ${y1}, ${x2-(right?spread:-spread)} ${y2}, ${x2} ${y2}`;
      } else {
        const down = dy > 0;
        x1=a.cx; x2=b.cx; y1=down?a.bottom:a.top; y2=down?b.top:b.bottom;
        const spread=Math.max(24,Math.min(60,Math.abs(y2-y1)*.35));
        curve=`M ${x1} ${y1} C ${x1} ${y1+(down?spread:-spread)}, ${x2} ${y2-(down?spread:-spread)}, ${x2} ${y2}`;
      }
      const emphasized = !highlight.size || highlight.has(e.a) || highlight.has(e.b);
      const p = svg('path', {d:curve, class:'b-link' + (emphasized ? (highlight.size ? ' b-link-hit' : '') : ' b-link-dim'), 'marker-end':'url(#b-arrow)'}, layer);
      svg('title', {}, p, `${model.groups.get(e.a)?.name} → ${model.groups.get(e.b)?.name}: 정적 함수 연결 ${e.count}개 (선 선택 시 관련 호출 근거)`);
      p.style.pointerEvents='stroke';
      p.style.cursor='pointer';
      p.addEventListener('click', () => showEdgeEvidence(e));
    }
  }

  function showEdgeEvidence(link) {
    const answer = $('b-question-answer'); answer.replaceChildren();
    $('b-answer-heading').textContent = '영역 간 호출 근거';
    const from = model.groups.get(link.a), to = model.groups.get(link.b);
    element('strong', `${from?.name || link.a} → ${to?.name || link.b}`, answer);
    element('p', `정적 호출 후보 ${link.count}개를 합산한 연결선입니다. 실제 실행 순서·빈도는 알 수 없습니다.`, answer);
    const rows = element('div', undefined, answer, 'b-edge-examples');
    for (const ev of link.evidence.slice(0, 6)) {
      const item = element('div', undefined, rows, 'b-edge-example');
      element('button', `${truncate(ev.sourceName,20)}() → ${truncate(ev.targetName,20)}()`, item, 'b-edge-example-title', () => selectFunction(ev.source));
      element('small', `${ev.sourceFile} → ${ev.targetFile}`, item);
    }
    highlight = new Set([link.a,link.b]); selectedGroup = link.a;
    selectedFile=undefined;selectedFunction=undefined;activeQuestion='';
    renderGraph();detail();
  }
  // The function the detail buttons open: the selected one, otherwise a representative of the selected
  // file or group (an entry candidate first, then the one with the most outgoing calls).
  function representative() {
    if (!model) return undefined;
    if (selectedFunction) return selectedFunction;
    // A question answer may name its own focus (top class, busiest boundary function, most-called function).
    if (activeQuestion && questionFocus && groupOf(questionFocus) === selectedGroup) return questionFocus;
    const group = model.groups.get(selectedGroup);
    let ids = [];
    if (selectedFile) {
      const file = model.files.get(selectedFile);
      const fns = (file?.functions || []).filter(n => !model.semantic || !group || model.nodeGroup.get(n.id) === group.id);
      ids = fns.map(n => n.id);
    } else if (group) {
      ids = group.functionIds?.length ? group.functionIds : group.files.flatMap(f => (f.functions || []).map(n => n.id));
    }
    const usable = ids.filter(id => ['function','method'].includes(model.nodeById.get(id)?.type));
    if (!usable.length) {
      // No functions (config or docs files): fall back to the file itself, the most changed one first.
      const files = selectedFile ? [model.files.get(selectedFile)] : [...(group?.files || [])].sort((a, b) => (b.changes || 0) - (a.changes || 0));
      for (const f of files) { const node = f && (source.nodes || []).find(n => n.type === 'file' && n.file === f.path); if (node) return node.id; }
      return undefined;
    }
    return usable.sort((a, b) => (model.entryIds.has(b) - model.entryIds.has(a))
      || (model.outgoingNodes.get(b) || 0) - (model.outgoingNodes.get(a) || 0) || a.localeCompare(b))[0];
  }
  function setActions() {
    const id = representative(), fn = id && (model.nodeById.get(id) || (source.nodes || []).find(n => n.id === id));
    const isFile = fn?.type === 'file';
    const short = !fn ? '' : isFile ? fn.file.split('/').pop() : fn.name.split('.').slice(fn.type === 'method' ? -2 : -1).join('.') + (fn.type === 'class' ? '' : '()');
    const role = isFile ? '대표 파일' : fn?.type === 'class' ? '대표 클래스' : '대표 함수';
    $('b-open-a').disabled = !fn;
    $('b-open-code').disabled = !fn;
    $('b-open-a').textContent = fn && !selectedFunction ? `${role} ${short} 흐름 보기 →` : '코드 흐름에서 보기 →';
    $('b-open-code').textContent = fn && !selectedFunction ? `${role} ${short} 소스 열기 ↗` : '소스코드 열기 ↗';
    const hint = fn && !selectedFunction ? (isFile ? `함수가 없는 영역이라 파일 ${fn.file}을 열어요` : `이 영역의 ${role} ${fn.name} (${fn.file}:${fn.lineno || 1})`) : '';
    $('b-open-a').title = hint; $('b-open-code').title = hint;
  }
  function detail() {
    const body = $('b-detail-content'); body.replaceChildren();
    const title = $('b-selection-title'), subtitle = $('b-selection-subtitle');
    if (!model) {
      title.textContent = '분석을 준비하고 있습니다'; subtitle.textContent = '';
      element('p', '분석을 시작하면 프로젝트 구조가 표시됩니다.', body, 'b-placeholder'); setActions(); return;
    }
    const group = model.groups.get(selectedGroup);
    if (!group) {
      title.textContent = '지도에서 영역 선택'; subtitle.textContent = '구성 요소를 선택하면 하위 파일·함수가 나타납니다.';
      element('p', '왼쪽 위 지도의 큰 상자를 선택하세요.', body, 'b-placeholder'); setActions(); return;
    }
    if (selectedFunction) {
      const f = model.nodeById.get(selectedFunction);
      if (!f) { selectedFunction = undefined; detail(); return; }
      title.textContent = f.name;
      subtitle.textContent = `${f.file}:${f.lineno || 1} · ${f.type} · 정적 코드 관계`;
      const expl = element('div', undefined, body, 'b-detail-summary');
      element('strong', '함수 관계 근거', expl);
      element('p', `분석된 다른 함수로 향하는 호출 후보 ${model.outgoingNodes.get(f.id) || 0}개, 이 함수를 대상으로 하는 호출 후보 ${model.incomingNodes.get(f.id) || 0}개. 실제 실행 여부는 별도 검증이 필요합니다.`, expl);
      const sym=source.architecture_hierarchy?.symbols?.[f.id];
      if(sym) {element('p',`기능 후보: ${sym.label} · ${sym.basis==='ast'?'코드 구조로 확인':sym.basis==='mixed'?'코드 구조와 이름으로 추정':sym.basis==='name'?'이름으로 추정': '판단 보류'}`,expl);
        for(const ev of (sym.evidence||[]).slice(0,4))element('p',`${ev.line}행 · ${ev.detail}`,expl);
        if(sym.facets?.length)element('p',`보조 기술 동작: ${sym.facets.join(', ')} (주된 기능과 구분)`,expl);
      }
      element('button', '← 포함된 파일 보기', body, 'b-back-detail', () => selectFile(f.file));
      setActions(); return;
    }
    if (selectedFile) {
      const file = model.files.get(selectedFile);
      if (!file) { selectedFile = undefined; detail(); return; }
      title.textContent = file.path;
      subtitle.textContent = `${group.name} · 파일의 전체 함수 ${file.functions.length}개${model.semantic ? ' (현재 그룹 소속 함수만 아래 표시)' : ''}`;
      if (viewStyle === 'roles') {
        const hint = file.roleAnalysis;
        const exp = element('div', undefined, body, 'b-detail-summary');
        const sourceLabel = hint?.basis === 'code' ? '코드 구조로 확인' : (hint?.basis === 'callgraph' ? '호출 관계로 추정' : hint?.basis === 'path' ? '파일 경로로 추정' : '근거 부족');
        element('strong', `역할 추정 · ${sourceLabel} · 신뢰도 ${hint?.confidence === 'high' ? '높음(구문)' : hint?.confidence === 'medium' ? '중간' : '낮음'}`, exp);
        for (const item of (hint?.evidence || ['분류에 활용된 근거가 없습니다.']).slice(0,6)) element('p', item, exp);
        if (hint?.alternatives?.length) {
          element('strong', '다른 역할 후보', exp);
          for (const alt of hint.alternatives.slice(0, 3)) element('p', `${alt.label || alt.role}: 점수 ${alt.score}`, exp);
        }
        const ctx = hint?.call_context;
        if (ctx && (ctx.inbound_files || ctx.outbound_files)) {
          element('strong', '기존 A 그래프의 파일 간 호출 근거', exp);
          element('p', `이 파일을 호출하는 다른 파일 ${ctx.inbound_files}개 · 이 파일에서 호출하는 다른 파일 ${ctx.outbound_files}개`, exp);
          const callRows = element('div', undefined, exp, 'b-related');
          for (const ex of (ctx.examples || []).slice(0, 4)) {
            element('button', `${ex.direction === 'outgoing' ? '→':'←'} ${ex.from} → ${ex.to}`, callRows, 'b-related-link', () => {
              if (ex.source_id) window.KnitBBridge?.openA(ex.source_id);
            });
          }
        }
        element('small', '이 분류는 코드 구문을 기반으로 한 후보이며 실제 동작을 증명하지 않습니다.', exp);
      }
      // Functions of the file as a tree: top-level functions, then each class with its methods.
      element('button', `← ${group.name} 전체 파일로 돌아가기`, body, 'b-back-link', () => selectGroup(group.id));
      const fns = [...(model.semantic ? file.functions.filter(n=>model.nodeGroup.get(n.id)===group.id) : file.functions)].sort((a,b)=>(a.lineno||0)-(b.lineno||0));
      const listHead = element('div', undefined, body, 'b-detail-list-head');
      element('strong', `${file.path.split('/').pop()} 안의 함수 ${fns.length}개`, listHead);
      element('small', '클래스별로 묶었어요 · 이름을 누르면 그 함수 정보를, 코드 ↗를 누르면 소스를 열어요', listHead);
      if (!fns.length) { element('p', '분석된 함수 정의가 없어요.', body, 'b-placeholder'); setActions(); return; }
      const owners = new Map(); const top = [];
      for (const fn of fns) {
        if (fn.type === 'method') { const owner = fn.name.split('.').slice(0, -1).join('.'); if (!owners.has(owner)) owners.set(owner, []); owners.get(owner).push(fn); }
        else top.push(fn);
      }
      const boxEl = element('div', undefined, body, 'b-tree-box');
      const rootUl = element('ul', undefined, boxEl, 'b-tree');
      const fileLi = element('li', undefined, rootUl, 'b-tree-dir');
      const fileBox = element('details', undefined, fileLi); fileBox.open = true;
      const fileSum = element('summary', undefined, fileBox);
      element('span', file.path.split('/').pop(), fileSum, 'b-tree-dir-name');
      element('small', `${file.path} · 함수 ${fns.length}개${file.changes ? ` · Git 변경 ${file.changes}회` : ''}`, fileSum);
      const fileUl = element('ul', undefined, fileBox, 'b-tree-children');
      const fnRow = (fn, parent) => {
        const row = element('li', undefined, parent, 'b-fn-row');
        const kind = fn.type === 'method' ? ['method', 'M'] : ['function', 'F'];
        const badge = element('span', kind[1], row, 'kc-kind'); badge.dataset.kind = kind[0];
        element('button', fn.name.split('.').pop() + '()', row, 'b-fn-name', () => selectFunction(fn.id)).title = fn.name;
        element('small', `${fn.lineno || 1}행 · 호출 대상 ${model.outgoingNodes.get(fn.id) || 0}개`, row, 'b-fn-meta');
        element('button', '코드 ↗', row, 'b-inline-action', () => window.KnitBBridge?.openCode(fn.id));
      };
      for (const fn of top) fnRow(fn, fileUl);
      for (const [owner, methods] of owners) {
        const cls = (source.nodes || []).find(n => n.type === 'class' && n.name === owner);
        const li = element('li', undefined, fileUl, 'b-tree-dir');
        const box = element('details', undefined, li); box.open = owners.size <= 3 || methods.length <= 12;
        const sum = element('summary', undefined, box);
        const badge = element('span', 'C', sum, 'kc-kind'); badge.dataset.kind = 'class';
        element('span', owner.split('.').pop(), sum, 'b-tree-class-name').title = owner;
        element('small', `메서드 ${methods.length}개${cls?.lineno ? ` · ${cls.lineno}행` : ''}`, sum);
        if (cls) { const open = element('button', '코드 ↗', sum, 'b-inline-action', e => { e.preventDefault(); window.KnitBBridge?.openCode(cls.id); }); open.title = '클래스 정의 열기'; }
        const ul = element('ul', undefined, box, 'b-tree-children');
        for (const fn of methods) fnRow(fn, ul);
      }
      setActions(); return;
    }
    title.textContent = group.name;
    subtitle.textContent = `파일 ${group.files.length}개 · 함수 ${group.functions}개 · 다른 영역 호출 관계 ${group.outgoingGroups.size + group.incomingGroups.size}개 방향`;
    const expl = element('div', undefined, body, 'b-detail-summary');
    element('strong', '구성 영역 요약', expl);
    const lines = model.semantic
      ? [`${group.layerName} 영역이에요. 함수·클래스 ${group.functions}개가 여기에 속해요.`,
         group.id === 'cap:unclassified' ? group.description : `코드 구조로 역할을 확인한 것 ${group.codeFiles}개, 이름으로 추정한 것 ${group.pathFiles}개예요.`,
         '자동으로 분류한 결과라서, 실제 역할은 함수를 눌러 확인해 주세요.']
      : viewStyle === 'roles'
        ? [`${group.description}.`, `코드 구조로 확인한 파일 ${group.codeFiles}개, 경로로 추정한 파일 ${group.pathFiles}개, 분류 못 한 파일 ${group.undecidedFiles}개예요.`, '자동으로 분류한 결과라서 실제 역할은 확인이 필요해요.']
        : ['같은 최상위 폴더의 파일을 묶었어요.', '영역 이름은 실제 폴더 이름이에요.'];
    element('p', lines.join('\n'), expl, 'b-detail-lines');
    if (viewStyle === 'roles') {
      const evidenceText = [...group.evidence].filter(x=>x!=='일치하는 경로 규칙 없음').slice(0,7).join(', ');
      element('p', '분류 단서: ' + (evidenceText || '명확한 코드 근거 부족'), expl);
    }
    // The question's related functions, shown first and marked again in the full list below.
    const allIds = model.semantic ? (group.functionIds || []) : group.files.flatMap(f => f.functions.map(n => n.id));
    const questionOn = !!activeQuestion && questionScores.size > 0;
    const relatedIds = questionOn ? allIds.filter(id => questionScores.has(id))
      .sort((a, b) => questionScores.get(b).score - questionScores.get(a).score || a.localeCompare(b)) : [];
    const relatedSet = new Set(relatedIds);
    // Functions grouped under their file, so names are read together with where they live.
    const renderByFile = (parent, ids, rowDetail, limit = 120) => {
      const byFile = new Map();
      for (const id of ids) { const fn = model.nodeById.get(id); if (!fn) continue; if (!byFile.has(fn.file)) byFile.set(fn.file, []); byFile.get(fn.file).push(fn); }
      const grid = element('div', undefined, parent, 'b-file-groups');
      let shown = 0;
      for (const [path, fns] of byFile) {
        if (shown >= limit) break;
        const file = model.files.get(path);
        const card = element('section', undefined, grid, 'b-file-group');
        const head = element('div', undefined, card, 'b-file-group-head');
        element('span', path.split('/').pop(), head, 'b-file-group-name');
        element('small', `함수 ${fns.length}개${file?.changes ? ` · Git 변경 ${file.changes}회` : ''}`, head);
        element('small', path, card, 'b-file-group-path').title = path;
        const rows = element('ul', undefined, card, 'b-file-group-rows');
        for (const fn of [...fns].sort((a, b) => (a.lineno || 0) - (b.lineno || 0))) {
          if (shown++ >= limit) break;
          const row = element('li', undefined, rows, 'b-fn-row');
          const kind = fn.type === 'method' ? ['method', 'M'] : fn.type === 'class' ? ['class', 'C'] : ['function', 'F'];
          const badge = element('span', kind[1], row, 'kc-kind'); badge.dataset.kind = kind[0];
          const short = fn.name.split('.').slice(fn.type === 'method' ? -2 : -1).join('.');
          const name = element('button', short, row, 'b-fn-name', () => selectFunction(fn.id)); name.title = fn.name;
          element('small', rowDetail(fn), row, 'b-fn-meta');
          element('button', '코드 ↗', row, 'b-inline-action', () => window.KnitBBridge?.openCode(fn.id));
        }
      }
      if (ids.length > limit) element('p', `나머지 ${ids.length - limit}개는 코드 흐름에서 확인할 수 있어요.`, parent, 'b-placeholder');
    };
    const allMatch = questionOn && relatedIds.length > 0 && relatedIds.length === allIds.length;
    // Folder view answers inside the folder tree below (functions nested under their file).
    if (questionOn && model.semantic) {
      const box = element('div', undefined, body, 'b-question-related');
      const head = element('div', undefined, box, 'b-question-related-head');
      element('strong', `"${QUESTIONS[activeQuestion]}"에 해당하는 함수 ${relatedIds.length}개`, head);
      element('small', allMatch ? `이 영역의 함수 ${allIds.length}개가 모두 해당해요` : `이 영역의 함수 ${allIds.length}개 중 ${relatedIds.length}개 · 파일별로 묶었어요`, head);
      if (!relatedIds.length) element('p', '이 영역에서는 질문에 해당하는 함수를 찾지 못했어요.\n아래 전체 목록을 확인해 주세요.', box, 'b-placeholder b-answer-text');
      else renderByFile(box, relatedIds, fn => { const d = questionScores.get(fn.id)?.detail; return `${d ? d + ' · ' : ''}${fn.lineno || 1}행`; });
    }
    const related = visibleEdges().filter(e=>e.a===group.id||e.b===group.id).sort((a,b)=>b.count-a.count).slice(0,5);
    if (related.length) {
      const rel = element('div', undefined, body, 'b-related');
      element('strong','다른 구성 영역과의 실제 호출 근거',rel);
      for (const r of related) {
        const other = model.groups.get(r.a===group.id?r.b:r.a);
        element('button', `${r.a===group.id?'→':'←'} ${other?.name||'영역'} · ${r.count}개 호출 후보 보기`, rel,'b-related-link', () => showEdgeEvidence(r));
      }
    }
    // The rest of the area. When every function answers the question, the list above is already the whole area.
    const listHead = element('div', undefined, body, 'b-detail-list-head');
    if (model.semantic) {
      const rest = allIds.filter(id => !relatedSet.has(id));
      const callDetail = fn => `${fn.lineno || 1}행 · 호출 대상 ${model.outgoingNodes.get(fn.id) || 0}개`;
      // With a question, the answer's functions are the whole point; the rest stays one click away (전체 보기).
      if (allMatch) element('small', '이 영역의 함수·클래스가 모두 위 목록에 있어요.', listHead);
      else if (questionOn && relatedIds.length) element('small', `질문과 관계없는 나머지 ${rest.length}개는 '전체 보기'를 누른 뒤 이 영역을 다시 누르면 볼 수 있어요.`, listHead);
      else { element('strong', `이 영역의 전체 함수·클래스 ${allIds.length}개`, listHead); element('small', '파일별로 묶었어요', listHead); renderByFile(body, allIds, callDetail); }
      setActions();return;
    }
    const relatedIn = file => file.functions.filter(n => relatedSet.has(n.id)).length;
    const files = group.files;
    const withRelated = files.filter(f => relatedIn(f)).length;
    if (questionOn) {
      element('strong', `"${QUESTIONS[activeQuestion]}"에 해당하는 함수 ${relatedIds.length}개 · 파일 ${withRelated}개`, listHead);
      element('small', `이 영역의 파일 ${files.length}개를 폴더별로 묶고, 해당하는 함수는 파일 아래에 보여줘요`, listHead);
    } else {
      element('strong', `이 영역의 전체 파일 ${files.length}개`, listHead);
      element('small', '폴더별로 묶었어요 · 폴더 이름을 누르면 접고 펼 수 있어요', listHead);
    }
    // Folder tree, like the `tree` command: folders first, then files, each folder with its totals.
    const root = {dirs: new Map(), files: []};
    for (const file of files) {
      const parts = file.path.split('/'); let node = root;
      for (const dir of parts.slice(0, -1)) { if (!node.dirs.has(dir)) node.dirs.set(dir, {dirs: new Map(), files: []}); node = node.dirs.get(dir); }
      node.files.push(file);
    }
    const totals = node => {
      const sub = [...node.dirs.values()].map(totals);
      return node.total = {files: node.files.length + sub.reduce((a, t) => a + t.files, 0),
        changes: node.files.reduce((a, f) => a + (f.changes || 0), 0) + sub.reduce((a, t) => a + t.changes, 0),
        related: node.files.reduce((a, f) => a + relatedIn(f), 0) + sub.reduce((a, t) => a + t.related, 0)};
    };
    totals(root);
    // Only the three most relevant files start unfolded, so a broad answer does not become a wall of functions.
    const bestScore = f => Math.max(0, ...f.functions.filter(n => relatedSet.has(n.id)).map(n => questionScores.get(n.id).score));
    const openFiles = new Set(files.filter(f => relatedIn(f)).sort((a, b) => bestScore(b) - bestScore(a) || relatedIn(b) - relatedIn(a)).slice(0, 3).map(f => f.path));
    const drawDir = (node, parent, depth) => {
      const list = element('ul', undefined, parent, depth ? 'b-tree-children' : 'b-tree');
      for (const [name, child] of [...node.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
        // A folder with a single sub-folder and no files is shown as one line (src/flask/).
        let label = name + '/', inner = child;
        while (!inner.files.length && inner.dirs.size === 1) { const [n2, c2] = [...inner.dirs][0]; label += n2 + '/'; inner = c2; }
        const li = element('li', undefined, list, 'b-tree-dir');
        const box = element('details', undefined, li); box.open = true;
        const sum = element('summary', undefined, box);
        element('span', label, sum, 'b-tree-dir-name');
        element('small', `파일 ${inner.total.files}개${inner.total.changes ? ` · Git 변경 ${inner.total.changes}회` : ''}`, sum);
        if (questionOn && inner.total.related) element('span', `해당 ${inner.total.related}`, sum, 'b-related-badge');
        drawDir(inner, box, depth + 1);
      }
      for (const file of [...node.files].sort((a, b) => a.path.localeCompare(b.path))) {
        const n = relatedIn(file);
        const li = element('li', undefined, list, 'b-tree-file' + (n ? ' is-related' : ''));
        element('button', file.path.split('/').pop(), li, 'b-tree-file-name', () => selectFile(file.path)).title = `${file.path} · 눌러서 함수 보기`;
        element('small', `함수 ${file.functions.length}개${file.changes ? ` · Git 변경 ${file.changes}회` : ''}`, li);
        if (n) element('span', `해당 ${n}`, li, 'b-related-badge');
        if (!n) continue;
        // The question's functions in this file, one per line under the file.
        const fns = file.functions.filter(f => relatedSet.has(f.id)).sort((a, b) => questionScores.get(b.id).score - questionScores.get(a.id).score || (a.lineno || 0) - (b.lineno || 0));
        const fold = element('details', undefined, li, 'b-tree-fold'); fold.open = openFiles.has(file.path);
        element('summary', `해당 함수 ${fns.length}개`, fold);
        const sub = element('ul', undefined, fold, 'b-tree-children b-tree-fns');
        for (const fn of fns.slice(0, 12)) {
          const row = element('li', undefined, sub, 'b-fn-row');
          const kind = fn.type === 'method' ? ['method', 'M'] : fn.type === 'class' ? ['class', 'C'] : ['function', 'F'];
          const badge = element('span', kind[1], row, 'kc-kind'); badge.dataset.kind = kind[0];
          element('button', fn.name.split('.').slice(fn.type === 'method' ? -2 : -1).join('.'), row, 'b-fn-name', () => selectFunction(fn.id)).title = fn.name;
          const d = questionScores.get(fn.id)?.detail;
          element('small', `${d ? d + ' · ' : ''}${fn.lineno || 1}행`, row, 'b-fn-meta');
          element('button', '코드 ↗', row, 'b-inline-action', () => window.KnitBBridge?.openCode(fn.id));
        }
        if (fns.length > 12) element('button', `+ ${fns.length - 12}개 더 · 파일 열어 보기`, element('li', undefined, sub), 'b-tree-more', () => selectFile(file.path));
      }
    };
    drawDir(root, element('div', undefined, body, 'b-tree-box'), 0);
    setActions();
  }
  function ask(question) {
    if (!model) return;
    activeQuestion = question;
    for (const btn of document.querySelectorAll('[data-b-question]')) btn.classList.toggle('active', btn.dataset.bQuestion === question);
    const answer = $('b-question-answer'); answer.replaceChildren();
    $('b-answer-heading').textContent = QUESTIONS[question] || '질문에 대한 답변';
    let picks = [], text='', items = [];
    questionFocus = undefined; questionScores = new Map();
    const groups = availableGroups();
    const score = (id, value, detail) => { if (model.nodeById.has(id)) questionScores.set(id, {score: value, detail}); };
    const shownGroup = id => groups.includes(model.groups.get(id));
    // Areas ranked by a per-area score; each area keeps the nodes that earned it.
    const rankAreas = scores => [...scores].filter(([id]) => shownGroup(id)).sort((a,b) => b[1] - a[1]).slice(0, 4).map(([id]) => model.groups.get(id));
    if (question === 'concepts') {
      // Classes that are created, referenced or inherited from most often.
      const classScore = new Map();
      const fromApp = e => !isTestPath(model.nodeById.get(e.source)?.file || '');
      for (const e of source.edges || []) if (['instantiates','references','inherits'].includes(e.type) && fromApp(e)) {
        const n = model.nodeById.get(e.target);
        if (n?.type !== 'class' || isTestPath(n.file || '')) continue;
        const entry = classScore.get(n.id) || {score: 0, real: false};
        entry.score += e.type === 'instantiates' ? 3 : e.type === 'inherits' ? 2 : 1;
        if (e.type !== 'references') entry.real = true;
        classScore.set(n.id, entry);
      }
      // Only classes that are actually created or inherited from; type-hint-only helpers are left out.
      for (const [id, v] of classScore) if (v.real) questionScores.set(id, {score: v.score, detail: `중요도 ${v.score}`});
      const top = [...classScore].filter(([, v]) => v.real).map(([id, v]) => [id, v.score]).sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
      const areas = new Map(); for (const [id, s] of top) { const g = groupOf(id); if (g && shownGroup(g)) areas.set(g, (areas.get(g) || 0) + s); }
      picks = rankAreas(areas);
      items = top.map(([id]) => { const n = model.nodeById.get(id);
        const made = (source.edges || []).filter(e => e.target === id && e.type === 'instantiates' && fromApp(e)).length;
        const used = (source.edges || []).filter(e => e.target === id && ['references','inherits'].includes(e.type) && fromApp(e)).length;
        return {id, label: n.name.split('.').pop(), detail: `만들어지는 곳 ${made} · 쓰이는 곳 ${used}`}; });
      questionFocus = top.find(([id]) => groupOf(id) === picks[0]?.id)?.[0];
      text = top.length ? `코드에서 자주 만들어지고 쓰이는 클래스 ${top.length}개예요. 이 클래스들을 먼저 알면 다른 코드가 훨씬 잘 읽혀요.` : '자주 쓰이는 클래스를 찾지 못했어요. 함수 위주로 짜인 프로젝트일 수 있어요.';
    } else if (question === 'boundary') {
      // Call sites whose origin is proven statically, sorted into library · network · file · DB.
      const kind = c => {
        const name = c.evidence?.origin_name || c.callee_text || '', root = name.split('.')[0];
        if (c.origin_kind === 'EXTERNAL_IMPORT') {
          if (/^(pytest|unittest|mock|trustme|setuptools|hypothesis)$/.test(root)) return null;
          return /^(sqlalchemy|psycopg2?|pymysql|pymongo|redis|sqlite3)$/.test(root) ? 'DB' : `외부 라이브러리 ${root}`;
        }
        if (c.origin_kind === 'STDLIB') {
          if (/^(socket|ssl|http\.client|urllib\.request|ftplib|smtplib|asyncio\.open_connection)/.test(name)) return `네트워크 ${root}`;
          if (/^(sqlite3|dbm|shelve)/.test(name)) return 'DB';
          if (/^(shutil|tempfile|zipfile|tarfile|io\.open|os\.(remove|unlink|rename|replace|makedirs|mkdir|listdir|scandir))/.test(name)) return '파일';
        }
        if (c.origin_kind === 'BUILTIN' && c.callee_text === 'open') return '파일';
        return null;
      };
      const areas = new Map(), perArea = new Map(), perFn = new Map();
      for (const c of source.call_statuses || []) {
        const k = c.status === 'KNOWN_NON_INTERNAL' && c.caller_id && kind(c);
        if (!k || isTestPath(c.file || '')) continue;
        const g = groupOf(c.caller_id); if (!shownGroup(g)) continue;
        areas.set(g, (areas.get(g) || 0) + 1);
        if (!perArea.has(g)) perArea.set(g, new Map());
        perArea.get(g).set(k, (perArea.get(g).get(k) || 0) + 1);
        perFn.set(c.caller_id, (perFn.get(c.caller_id) || 0) + 1);
      }
      for (const [id, n] of perFn) score(id, n, `바깥 호출 ${n}곳`);
      picks = rankAreas(areas);
      items = picks.map(g => ({group: g.id, label: g.name, detail: [...perArea.get(g.id)].sort((a,b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} ${n}곳`).join(' · ')}));
      questionFocus = [...perFn].filter(([id]) => groupOf(id) === picks[0]?.id).sort((a,b) => b[1] - a[1])[0]?.[0];
      text = picks.length ? '코드에서 출처를 확인한 외부 라이브러리·네트워크·파일·DB 호출이 있는 영역이에요. 버그나 설정 문제가 자주 생기는 경계라서 먼저 알아 두면 좋아요.' : '외부 라이브러리·네트워크·파일·DB를 쓰는 호출을 코드에서 확인하지 못했어요. 실제로 없다는 뜻은 아니에요.';
    } else if (question === 'careful') {
      // Many callers (static) plus files that often change together (Git) → check these together when editing.
      const appCallers = new Map();
      // Explicit calls only: implicit ones (for-loops, with-blocks) and special methods like __iter__ are not edit hot spots.
      for (const e of source.edges || []) if (['calls','calls_override'].includes(e.type) && !isTestPath(model.nodeById.get(e.source)?.file || '') && !/^__\w+__$/.test(model.nodeById.get(e.target)?.name.split('.').pop() || '')) {
        if (!appCallers.has(e.target)) appCallers.set(e.target, new Set());
        appCallers.get(e.target).add(e.source);
      }
      const callers = [...appCallers].map(([id, set]) => [id, set.size]).filter(([id]) => ['function','method'].includes(model.nodeById.get(id)?.type) && !isTestPath(model.nodeById.get(id).file || '') && shownGroup(groupOf(id)))
        .sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
      for (const [id, set] of appCallers) if (['function','method'].includes(model.nodeById.get(id)?.type) && !isTestPath(model.nodeById.get(id).file || '')) score(id, set.size, `부르는 곳 ${set.size}`);
      const pairs = new Map(); for (const p of source.history?.pairs || []) for (const f of [p.source, p.target]) pairs.set(f, (pairs.get(f) || 0) + 1);
      const areas = new Map();
      for (const [id, n] of callers) areas.set(groupOf(id), (areas.get(groupOf(id)) || 0) + n);
      for (const g of groups) { const co = g.files.reduce((s, f) => s + (pairs.get(f.path) || 0), 0); if (co) areas.set(g.id, (areas.get(g.id) || 0) + co); }
      picks = rankAreas(areas);
      items = callers.slice(0, 5).map(([id, n]) => ({id, label: model.nodeById.get(id).name.split('.').slice(-2).join('.'), detail: `부르는 곳 ${n}`}));
      const coFiles = [...pairs].filter(([f]) => !isTestPath(f)).sort((a,b) => b[1] - a[1]).slice(0, 3);
      questionFocus = callers.find(([id]) => groupOf(id) === picks[0]?.id)?.[0];
      text = picks.length ? `테스트를 뺀 코드에서 많이 불리는 함수가 있거나 다른 파일과 자주 함께 바뀌는 영역이에요. 고칠 때 함께 확인할 후보예요(실제 영향을 증명하지는 않아요).${coFiles.length ? ` 자주 함께 바뀌는 파일: ${coFiles.map(([f, n]) => `${f.split('/').pop()} ${n}곳과`).join(', ')}.` : ''}` : '많이 불리거나 자주 함께 바뀌는 곳을 찾지 못했어요.';
    } else if (question === 'start') {
      for (const id of model.entryIds) if (!isTestPath(model.nodeById.get(id)?.file || '')) score(id, 1 + (model.outgoingNodes.get(id) || 0), '시작 후보');
      const entryFiles = [...model.entryIds].map(id => model.nodeById.get(id)).filter(n => n && model.files.has(n.file) && !isTestPath(n.file));
      picks = [...new Set(entryFiles.map(n => model.files.get(n.file).group))].map(id=>model.groups.get(id)).filter(g=>groups.includes(g));
      if (picks.length) text = `코드를 읽기 시작하기 좋은 함수(시작 후보)가 ${entryFiles.length}개 있고, 그 함수들이 속한 영역이에요. 여기서부터 따라가면 돼요.`;
      else {
        // A name-based heuristic is never represented as a verified call entry point.
        picks = model.semantic ? groups.filter(g=>g.layer==='interface'&&['cli','setup','server','public_api'].includes(g.roleId)).slice(0,6) : groups.filter(g => g.files.some(f => /(^|\/)(__main__|main|app|cli|manage|wsgi|asgi)\.py$/i.test(f.path))).slice(0, 6);
        text = picks.length ? '확인된 진입점이 없어 일반적인 실행 파일명에 맞는 후보를 표시합니다. 실제 시작점은 확인이 필요합니다.' : '확인된 진입점이 없습니다. 코드에 따라 실행이 시작되는 위치는 다를 수 있습니다.';
      }
    } else if (question === 'hub') {
      // Functions that call into, or are called from, another area.
      const cross = new Map();
      for (const e of source.edges || []) if (['calls','calls_override'].includes(e.type)) { const a = groupOf(e.source), b = groupOf(e.target); if (a && b && a !== b) { cross.set(e.source, (cross.get(e.source) || 0) + 1); cross.set(e.target, (cross.get(e.target) || 0) + 1); } }
      for (const [id, n] of cross) score(id, n, `다른 영역과 호출 ${n}개`);
      picks = groups.filter(g => g.outgoing+g.incoming>0).sort((a,b)=>(b.outgoing+b.incoming)-(a.outgoing+a.incoming)).slice(0, 4);
      items = picks.map(g => ({group: g.id, label: g.name, detail: `연결된 영역 ${new Set([...g.outgoingGroups, ...g.incomingGroups]).size}개 · 호출 ${g.outgoing + g.incoming}개`}));
      text = picks.length ? '다른 영역과 주고받는 호출이 가장 많은 영역이에요. 여러 기능이 지나가는 길목이라 구조를 이해하는 중심이 돼요(실행 빈도와는 달라요).' : '영역 사이의 호출을 찾지 못했어요.';
    } else if (question === 'recent') {
      for (const f of model.files.values()) if (f.changes) for (const n of f.functions) score(n.id, f.changes, '');
      picks = groups.filter(g=>g.changes>0).sort((a,b)=>b.changes-a.changes).slice(0, 4);
      items = picks.map(g => ({group: g.id, label: g.name, detail: `변경 ${g.changes}회 · 파일 ${g.files.filter(f => f.changes).length}개`}));
      const h = source.history;
      text = picks.length ? `최근 ${h?.days || ''}일 동안 Git 기록에서 파일이 많이 바뀐 영역이에요. 지금 활발히 고쳐지는 곳이라 동료에게 물어볼 거리가 많은 곳이기도 해요.` : 'Git 변경 기록이 없어요. ZIP으로 받았다면 git clone으로 다시 받아 주세요.';
    }
    highlight = new Set(picks.map(g=>g.id));
    // No matching area: clear the selection so the detail buttons do not point at an unrelated function.
    selectedGroup = picks.length ? picks[0].id : undefined;
    selectedFile = undefined; selectedFunction = undefined;
    element('p', text.replace(/(?<=[.!?)])\s+(?=\S)/g, '\n'), answer, 'b-answer-text');
    // Items: classes or functions (open them) or areas with a one-line reason; otherwise plain area links.
    if (items.length) {
      const list = element('div', undefined, answer, 'b-answer-items');
      for (const item of items) {
        const row = element('button', undefined, list, 'b-answer-item', () => item.id ? selectFunction(item.id) : selectGroup(item.group));
        if (item.group) row.dataset.group = item.group;
        element('span', item.label, row, item.id ? 'b-answer-name code' : 'b-answer-name');
        element('small', item.detail, row);
      }
    }
    if (picks.length && items.every(item => item.id)) {
      const links = element('div', undefined, answer, 'b-answer-links');
      for (const g of picks) element('button', g.name, links, undefined, () => selectGroup(g.id)).dataset.group = g.id;
    }
    summary(); renderGraph(); detail(); markAnswerArea();
  }
  // Group of a node in either view: its symbol group (roles) or its file's group (folders).
  function groupOf(id) {
    const n = model.nodeById.get(id);
    // Roles view: only symbols the classifier placed in an area. Folders view: the file's folder group.
    if (model.semantic) return model.nodeGroup.get(id);
    return n && model.files.get(n.file)?.group;
  }
  function selectionAnswer() {
    if (!model || activeQuestion) return;
    const answer = $('b-question-answer');
    const heading = $('b-answer-heading');
    answer.replaceChildren();
    const group = model.groups.get(selectedGroup);
    if (selectedFunction) {
      const fn = model.nodeById.get(selectedFunction);
      heading.textContent = '선택한 함수 요약';
      if (fn) element('p', `${fn.name}() · ${fn.file}:${fn.lineno || 1} · 호출 대상 ${model.outgoingNodes.get(fn.id) || 0}개 후보`, answer);
    } else if (selectedFile) {
      const file = model.files.get(selectedFile);
      heading.textContent = '선택한 파일 요약';
      if (file) {
        element('strong', file.path, answer);
        const basis = {code: '코드 구조로 역할을 확인했어요.', callgraph: '호출 관계로 역할을 추정했어요.', path: '파일 경로로 역할을 추정했어요.'}[file.roleAnalysis?.basis];
        element('p', `${group?.name || '분류 안 된'} 영역의 파일이에요.\n함수 ${file.functions.length}개가 들어 있어요.${basis ? '\n' + basis : ''}`, answer, 'b-answer-text');
      }
    } else if (group) {
      heading.textContent = '선택한 영역 요약';
      element('strong', group.name, answer);
      element('p', model.semantic ? `${group.layerName} 영역이에요. 함수·클래스 ${group.functions}개, 파일 ${group.files.length}개가 속해요.` : `${group.roleId === 'folder' ? '같은 폴더의 파일을 묶은 영역이에요.' : group.description + '.'}\n파일 ${group.files.length}개, 함수 ${group.functions}개가 속해요.`, answer, 'b-answer-text');
      element('p', '영역과 호출 관계는 코드에서 자동으로 찾은 결과예요.\n아래에서 자세한 근거를 볼 수 있어요.', answer, 'b-answer-text');
    } else {
      heading.textContent = '프로젝트 구조 안내';
      element('p', '오른쪽에서 질문을 선택하거나 지도 속 구성 영역을 누르세요.', answer);
    }
  }
  function render() {
    if (!model) return;
    summary(); renderGraph(); detail(); selectionAnswer();
    for (const btn of document.querySelectorAll('[data-b-question]')) btn.classList.toggle('active', btn.dataset.bQuestion === activeQuestion);
  }
  function setData(data) {
    source=data; model=compute(data);
    selectedFile=undefined; selectedFunction=undefined;
    if (!model.groups.has(selectedGroup)) selectedGroup=undefined;
    activeQuestion=''; highlight=new Set();
    for (const btn of document.querySelectorAll('[data-b-question]')) btn.classList.remove('active');
    $('b-question-answer').textContent='영역을 클릭하거나 질문을 선택하면 해당 근거를 확인할 수 있습니다.';
    const first=availableGroups()[0]; if (first && !selectedGroup) selectedGroup=first.id;
    render();
  }
  function onResize() { if (!$('b-mode').hidden && model) scheduleLinks(); }
  $('b-show-tests').addEventListener('change', e => { showTests=!!e.target.checked; highlight.clear(); render(); });
  $('b-view-style').addEventListener('change', e => {
    viewStyle = e.target.value === 'folders' ? 'folders':'roles';
    if (!source) return;
    model=compute(source); selectedGroup=undefined; selectedFile=undefined; selectedFunction=undefined;
    activeQuestion=''; highlight=new Set();
    $('b-question-answer').textContent='아키텍처 영역을 누르면 파일·함수와 호출 근거를 확인할 수 있습니다.';
    const first=availableGroups()[0];if(first)selectedGroup=first.id;
    render();
  });
  $('b-reset').addEventListener('click', () => {
    selectedGroup=undefined;selectedFile=undefined;selectedFunction=undefined;activeQuestion='';highlight.clear();
    $('b-question-answer').textContent='관심 있는 질문이나 지도 속 영역을 선택해보세요.';
    render();
  });
  $('b-zoom-in').addEventListener('click', () => setZoom(zoomK * 1.15));
  $('b-zoom-out').addEventListener('click', () => setZoom(zoomK / 1.15));
  $('b-zoom-fit').addEventListener('click', fitZoom);
  $('b-zoom-value').addEventListener('dblclick', () => setZoom(1));
  // Drag to pan, like the code-flow map. A click only counts when the pointer did not move.
  let pan = null, panned = false;
  const scrollBox = $('b-map-scroll');
  scrollBox.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.target.closest('select, input, textarea')) return;
    pan = {x: event.clientX, y: event.clientY, left: scrollBox.scrollLeft, top: scrollBox.scrollTop, id: event.pointerId, moved: false};
    panned = false;
  });
  scrollBox.addEventListener('pointermove', event => {
    if (!pan || event.pointerId !== pan.id) return;
    const dx = event.clientX - pan.x, dy = event.clientY - pan.y;
    if (!pan.moved && Math.hypot(dx, dy) < 4) return;
    if (!pan.moved) { pan.moved = true; scrollBox.setPointerCapture?.(event.pointerId); scrollBox.classList.add('panning'); }
    scrollBox.scrollLeft = pan.left - dx; scrollBox.scrollTop = pan.top - dy;
  });
  const endPan = () => { if (pan?.moved) panned = true; pan = null; scrollBox.classList.remove('panning'); };
  scrollBox.addEventListener('pointerup', endPan);
  scrollBox.addEventListener('pointercancel', endPan);
  scrollBox.addEventListener('click', event => { if (panned) { event.stopPropagation(); event.preventDefault(); panned = false; } }, true);
  $('b-map-scroll').addEventListener('wheel', event => {
    // Pinch (reported as ctrl+wheel) and Ctrl+wheel zoom; a plain wheel keeps scrolling the map.
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const box = event.currentTarget.getBoundingClientRect();
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    setZoom(zoomK * Math.exp(Math.max(-.25, Math.min(.25, -delta * .006))), event.clientX - box.left, event.clientY - box.top);
  }, {passive:false});
  document.querySelectorAll('[data-b-question]').forEach(b => b.addEventListener('click', () => ask(b.dataset.bQuestion)));
  $('b-open-a').addEventListener('click', () => { const id = representative(); if (id) window.KnitBBridge?.openA(id); });
  $('b-open-code').addEventListener('click', () => { const id = representative(); if (id) window.KnitBBridge?.openCode(id); });
  window.KnitB = {setData, render, onResize};
})();
