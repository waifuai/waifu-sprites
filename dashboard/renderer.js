(function () {
  'use strict';

  var stage = document.getElementById('stage');
  var status = document.getElementById('status');
  var channel = '';
  var app = null;
  var current = null;
  var descriptor = null;
  var requested = null;
  var loading = false;
  var ready = false;
  var generation = 0;
  var zoom = 100;
  var offset = { x: 0, y: 0 };
  var drag = null;
  var activity = { state: 'idle', emotion: '' };
  var lastActivity = '';
  var expressions = [];
  var motions = [];
  var destroyed = false;
  var scriptPromise = null;
  var expressionVersion = 0;
  var desiredExpression = null;
  var applyingExpression = false;

  function send(type, payload) {
    window.parent.postMessage(Object.assign({ source: 'waifu-renderer', channel: channel, type: type }, payload || {}), '*');
  }

  function show(text) {
    status.textContent = text;
    send('status', { text: text });
  }

  function pinned(url) {
    var parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'cdn.jsdelivr.net' &&
      (/^\/gh\/[^/]+\/[^/@]+@[a-f0-9]{40}\//.test(parsed.pathname) ||
       /^\/npm\/(?:pixi\.js@6\.5\.10|pixi-live2d-display@0\.4\.0)\//.test(parsed.pathname)) &&
      !parsed.search && !parsed.hash && !parsed.username && !parsed.password;
  }

  function loadScript(asset) {
    return new Promise(function (resolve, reject) {
      if (!asset || !pinned(asset.url) || !/^sha(?:256-[A-Za-z0-9+/]{43}=|384-[A-Za-z0-9+/]{64})$/.test(asset.integrity || '')) {
        reject(new Error('Unpinned renderer dependency'));
        return;
      }
      var script = document.createElement('script');
      var timer = setTimeout(function () { script.remove(); reject(new Error('Renderer dependency timed out')); }, 20000);
      script.src = asset.url;
      script.integrity = asset.integrity;
      script.crossOrigin = 'anonymous';
      script.referrerPolicy = 'no-referrer';
      script.onload = function () { clearTimeout(timer); resolve(); };
      script.onerror = function () { clearTimeout(timer); reject(new Error('Renderer dependency could not be verified or loaded')); };
      document.head.appendChild(script);
    });
  }

  function dependencies(scripts) {
    if (scriptPromise) return scriptPromise;
    scriptPromise = Promise.resolve();
    scripts.forEach(function (script) { scriptPromise = scriptPromise.then(function () { return loadScript(script); }); });
    return scriptPromise.then(function () {
      if (destroyed) return;
      PIXI.live2d.config.sound = false;
      PIXI.live2d.config.logLevel = 0;
      app = new PIXI.Application({ width: stage.clientWidth, height: stage.clientHeight,
        backgroundAlpha: 0, antialias: true, autoDensity: true, resolution: Math.min(devicePixelRatio || 1, 2) });
      stage.appendChild(app.view);
      app.view.setAttribute('aria-label', 'Drag character to move; scroll to zoom');
      app.view.addEventListener('wheel', wheel, { passive: false });
      app.view.addEventListener('pointerdown', pointerDown);
      app.view.addEventListener('pointermove', pointerMove);
      app.view.addEventListener('pointerup', pointerUp);
      app.view.addEventListener('pointercancel', pointerUp);
      ready = true;
      nextModel();
    });
  }

  function resize() {
    if (!app || destroyed) return;
    app.renderer.resize(Math.max(1, stage.clientWidth), Math.max(1, stage.clientHeight));
    place();
  }

  function place() {
    if (!app || !current) return;
    var bounds = current.internalModel;
    var fit = Math.min(app.screen.width * 0.94 / bounds.width, app.screen.height * 0.94 / bounds.height);
    current.scale.set(fit * zoom / 100);
    current.position.set(app.screen.width / 2 + offset.x, app.screen.height / 2 + offset.y);
  }

  function setZoom(value) {
    if (!Number.isFinite(value)) return;
    zoom = Math.max(5, Math.min(200, Math.round(value)));
    place();
    send('zoom', { zoom: zoom });
  }

  function wheel(event) {
    event.preventDefault();
    setZoom(zoom + (event.deltaY > 0 ? -5 : 5));
  }

  function pointerDown(event) {
    if (event.button !== 0) return;
    drag = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
    app.view.setPointerCapture(event.pointerId);
  }

  function pointerMove(event) {
    if (!drag) return;
    offset.x = drag.ox + event.clientX - drag.x;
    offset.y = drag.oy + event.clientY - drag.y;
    place();
  }

  function pointerUp() { drag = null; }

  function clearModel() {
    expressionVersion++;
    desiredExpression = null;
    if (current) {
      app.stage.removeChild(current);
      current.destroy({ children: true, texture: true, baseTexture: true });
      current = null;
    }
    expressions = [];
    motions = [];
    lastActivity = '';
  }

  function resource(path, modelUrl) {
    if (typeof path !== 'string' || path.length > 2048) throw new Error('Invalid model resource');
    var url = new URL(path, modelUrl);
    var base = new URL(modelUrl);
    var root = base.pathname.match(/^\/gh\/[^/]+\/[^/@]+@[a-f0-9]{40}\//);
    if (!root || !pinned(url.href) || !url.pathname.startsWith(root[0])) throw new Error('Model resource escaped its immutable source');
    return url.href;
  }

  async function modelSettings(item) {
    if (!item || !pinned(item.url)) throw new Error('Unpinned model');
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 20000);
    var response;
    try { response = await fetch(item.url, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', integrity: item.manifestIntegrity, signal: controller.signal }); }
    finally { clearTimeout(timer); }
    if (!response.ok) throw new Error('Model manifest unavailable (' + response.status + ')');
    var raw = await response.text();
    if (raw.length > 1024 * 1024) throw new Error('Model manifest is too large');
    var data = JSON.parse(raw);
    var refs = data.FileReferences;
    if (!refs || typeof refs.Moc !== 'string' || !Array.isArray(refs.Textures)) throw new Error('Unsupported model manifest');
    refs.Moc = resource(refs.Moc, item.url);
    refs.Textures = refs.Textures.map(function (path) { return resource(path, item.url); });
    ['Physics', 'Pose'].forEach(function (key) {
      if (!refs[key]) return;
      var resolved = resource(refs[key], item.url);
      if ((item.omissions || []).some(function (entry) { return entry.url === resolved; })) delete refs[key];
      else refs[key] = resolved;
    });
    delete refs.DisplayInfo;
    delete refs.UserData;
    (refs.Expressions || []).forEach(function (entry) { entry.File = resource(entry.File, item.url); });
    Object.keys(refs.Motions || {}).forEach(function (group) {
      refs.Motions[group].forEach(function (entry) {
        entry.File = resource(entry.File, item.url);
        delete entry.Sound;
      });
    });
    data.url = item.url;
    return data;
  }

  async function nextModel() {
    if (loading || !ready || !requested || destroyed) return;
    loading = true;
    var item = requested;
    requested = null;
    var own = ++generation;
    clearModel();
    descriptor = item;
    show('Loading ' + item.name + '…');
    send('loading', { id: item.id });
    try {
      var settings = await modelSettings(item);
      var model = await PIXI.live2d.Live2DModel.from(settings, { autoInteract: false, motionPreload: 'NONE' });
      if (destroyed || own !== generation || requested) {
        model.destroy({ children: true, texture: true, baseTexture: true });
      } else {
        current = model;
        current.anchor.set(0.5, 0.5);
        app.stage.addChild(current);
        offset = { x: 0, y: 0 };
        expressions = (settings.FileReferences.Expressions || []).map(function (entry) { return entry.Name; });
        motions = [];
        Object.keys(settings.FileReferences.Motions || {}).forEach(function (group) {
          settings.FileReferences.Motions[group].forEach(function (entry, index) { motions.push({ group: group, index: index }); });
        });
        place();
        show('');
        send('ready', { id: item.id, expressions: expressions, motions: motions, zoom: zoom });
        applyActivity(activity);
      }
    } catch (error) {
      if (!destroyed && own === generation && !requested) {
        show(item.name + ' could not load. Select another model or retry.');
        send('error', { id: item.id, text: String(error.message || 'Model unavailable').slice(0, 180) });
      }
    } finally {
      loading = false;
      nextModel();
    }
  }

  function expression(name) {
    if (!current || (name !== '' && expressions.indexOf(name) < 0)) return;
    desiredExpression = { name: name, model: current, version: ++expressionVersion };
    applyExpression();
  }

  async function applyExpression() {
    if (applyingExpression) return;
    applyingExpression = true;
    try {
      while (desiredExpression && !destroyed) {
        var task = desiredExpression;
        desiredExpression = null;
        if (task.model !== current) continue;
        try {
          if (task.name === '') {
            var manager = task.model.internalModel.motionManager.expressionManager;
            if (manager) manager.resetExpression();
          } else {
            var ok = await task.model.expression(expressions.indexOf(task.name));
            if (ok === false) throw new Error('Expression unavailable');
          }
          if (task.model === current && task.version === expressionVersion) send('expression', { expression: task.name });
        } catch (_) {
          if (task.model === current && task.version === expressionVersion) show('That expression could not load.');
        }
      }
    } finally { applyingExpression = false; }
  }

  function motion(group, index) {
    if (!current || !motions.some(function (item) { return item.group === group && item.index === index; })) return;
    var selected = current;
    Promise.resolve(selected.motion(group, index, 3)).catch(function () {
      if (selected === current) show('That motion could not load.');
    });
  }

  function applyActivity(value) {
    activity = value;
    if (!current) return;
    var sig = value.state + '>' + value.emotion;
    if (sig === lastActivity) return;
    lastActivity = sig;
    var haru = { happy: 'f04', amused: 'f04', empathetic: 'f03', curious: 'f01', confused: 'f06',
      surprised: 'f05', embarrassed: 'f03', confident: 'f04', annoyed: 'f02', overwhelmed: 'f03', determined: 'f01', affectionate: 'f04' };
    var mao = { happy: 'exp_04', amused: 'exp_02', empathetic: 'exp_05', curious: 'exp_07', confused: 'exp_07',
      surprised: 'exp_07', embarrassed: 'exp_06', confident: 'exp_04', annoyed: 'exp_08', overwhelmed: 'exp_05', determined: 'exp_04', affectionate: 'exp_02' };
    var map = descriptor.id === 'haru' ? haru : descriptor.id === 'mao' ? mao : {};
    var face = map[value.emotion] || (value.state === 'error' ? (descriptor.id === 'haru' ? 'f03' : descriptor.id === 'mao' ? 'exp_05' : '') : '');
    expression(face);
    var emphasis = value.state === 'success' || value.state === 'speaking';
    var chosen = motions.find(function (item) { return emphasis ? /^(tapbody|tap)$/i.test(item.group) : /^idle$/i.test(item.group); });
    if (!chosen && motions.length && !emphasis) chosen = motions.find(function (item) { return item.group === ''; });
    if (chosen) motion(chosen.group, chosen.index);
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (event.source !== window.parent || !data || data.source !== 'waifu-host') return;
    if (data.type === 'init' && !channel && typeof data.channel === 'string' && Array.isArray(data.scripts)) {
      channel = data.channel;
      requested = data.model;
      dependencies(data.scripts).catch(function (error) { show('Renderer unavailable: ' + String(error.message || error).slice(0, 160)); send('error', { text: 'Renderer: ' + String(error.message || error).slice(0, 160) }); });
      return;
    }
    if (!channel || data.channel !== channel) return;
    if (data.type === 'model' && data.model && typeof data.model.id === 'string') { requested = data.model; nextModel(); }
    else if (data.type === 'zoom') setZoom(data.zoom);
    else if (data.type === 'reset') { offset = { x: 0, y: 0 }; setZoom(100); }
    else if (data.type === 'expression' && typeof data.expression === 'string') { lastActivity = ''; expression(data.expression); }
    else if (data.type === 'motion') { lastActivity = ''; motion(data.group, data.index); }
    else if (data.type === 'activity' && typeof data.state === 'string' && typeof data.emotion === 'string') {
      if (data.force) lastActivity = '';
      applyActivity({ state: data.state, emotion: data.emotion });
    }
    else if (data.type === 'visible' && app) { if (data.visible) app.start(); else app.stop(); }
  });

  window.addEventListener('resize', resize);
  window.addEventListener('pagehide', function () {
    destroyed = true;
    generation++;
    clearModel();
    if (app) app.destroy(true, { children: true, texture: true, baseTexture: true });
  });
})();
